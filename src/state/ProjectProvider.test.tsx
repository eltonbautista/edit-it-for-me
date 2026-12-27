import { useEffect } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { FakeDirectoryHandle, asHandle } from '../test/fakeFs'
import { renameSpeaker } from '../core/script'
import type { Layer, TitleLayer, Transcript } from '../core/types'
import { PlanBox } from '../components/PlanBox'
import { useKeptLayer } from '../hooks/useKeptLayer'
import { switchBlockers } from '../hooks/beforeSwitch'
import { MemoryStore } from '../store/MemoryStore'
import { ProjectProvider } from './ProjectProvider'
import { useProject } from './useProject'
import type { ProjectApi } from './useProject'

let api: ProjectApi
function Probe() {
  const current = useProject()
  useEffect(() => {
    api = current // updated after each commit, so tests always read the latest state
  })
  return <p data-testid="phase">{current.state.phase}</p>
}

async function mount(files: Record<string, string>, prepare: (store: MemoryStore) => void = () => {}) {
  const store = new MemoryStore({ name: 'trip', files })
  prepare(store)
  const writeCuts = vi.spyOn(store, 'writeCuts')
  render(
    <ProjectProvider store={store}>
      <Probe />
    </ProjectProvider>,
  )
  // the DOM can say "ready" a moment before the probe has handed over the loaded state, so wait for the state
  await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
  vi.useFakeTimers() // after loading, so waiting for the screen uses real time
  return { store, writeCuts }
}

const settle = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const external = async (store: MemoryStore, text: string) => {
  store.externalWrite('cuts.txt', text)
  await act(async () => {
    store.tick()
    await vi.advanceTimersByTimeAsync(0) // let the re-read resolve
  })
}

afterEach(() => vi.useRealTimers())

describe('ProjectProvider', () => {
  it('shows what the render command is doing, and follows it', async () => {
    const working = { state: 'working', message: 'Rendering 3 cuts...', updated: 1 }
    const { store } = await mount({ 'status.json': JSON.stringify(working) })
    expect(api.state.status).toEqual(working)
    const done = { state: 'idle', message: 'Done', updated: 2 }
    store.externalWrite('status.json', JSON.stringify(done))
    await act(async () => {
      store.tick()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(api.state.status).toEqual(done)
  })

  it('notices a render that finished between reading the status and starting to watch', async () => {
    const { store } = await mount({ 'status.json': '{"state":"working","message":"Rendering...","updated":1}' }, (s) => {
      const read = s.readStatus.bind(s)
      vi.spyOn(s, 'readStatus').mockImplementationOnce(async () => {
        const first = await read()
        s.externalWrite('status.json', '{"state":"idle","message":"Done","updated":2}')
        return first
      })
    })
    await act(async () => {
      store.tick()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(api.state.status?.state).toBe('idle')
  })

  it('opens a folder without cuts.txt as an empty doc and writes nothing', async () => {
    const { writeCuts } = await mount({})
    expect(api.state.doc.cuts).toEqual([])
    await settle(1000)
    expect(writeCuts).not.toHaveBeenCalled()
  })

  it('loads cuts, clips and settings from the store', async () => {
    await mount({ 'cuts.txt': 'a.mp4 1 2\n', 'a.mp4': 'x', 'reel.settings.json': '{"fit":"blur"}' })
    expect(api.state.doc.cuts).toHaveLength(1)
    expect(api.state.clips).toEqual(['a.mp4'])
    expect(api.state.settings.fit).toBe('blur')
  })

  it('writes an edit once, 400 ms after the last change', async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
    act(() => api.dispatch({ type: 'edit', edit: { op: 'move', from: 0, to: 1 } }))
    await settle(399)
    expect(writeCuts).not.toHaveBeenCalled()
    act(() => api.dispatch({ type: 'edit', edit: { op: 'move', from: 0, to: 1 } })) // restarts the timer
    await settle(399)
    expect(writeCuts).not.toHaveBeenCalled()
    await settle(1)
    expect(writeCuts).toHaveBeenCalledTimes(1)
    expect(writeCuts).toHaveBeenCalledWith('a.mp4 1 2\nb.mp4 3 4\n', expect.any(Number))
    expect(api.state.dirty).toBe(false)
    expect(api.state.lastModified).toBe((await store.readCuts())?.modified)
  })

  it('does not treat its own write as an external change', async () => {
    const { store } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
    act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    await settle(400)
    await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
    expect(api.state.conflict).toBeNull()
    expect(api.state.doc.cuts).toHaveLength(1)
  })

  it('writes settings changes after the same debounce', async () => {
    const { store } = await mount({})
    const writeSettings = vi.spyOn(store, 'writeSettings')
    act(() => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, maxLength: 45 } }))
    await settle(400)
    expect(writeSettings).toHaveBeenCalledTimes(1)
    expect((await store.readSettings())?.maxLength).toBe(45)
  })

  it('shows an external change straight away while there are no unsaved edits', async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\n' })
    await external(store, 'z.mp4 5 6\n')
    expect(api.state.doc.cuts.map((c) => c.file)).toEqual(['z.mp4'])
    await settle(1000)
    expect(writeCuts).not.toHaveBeenCalled()
  })

  it('goes read-only, with the error line, when cuts.txt is invalid, and never writes', async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\n' })
    await external(store, 'a.mov 0:01\n')
    expect(api.state.readOnly).toBe(true)
    expect(api.state.parseErrors[0].line).toBe(1)
    act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    await settle(1000)
    expect(writeCuts).not.toHaveBeenCalled()
  })

  it('raises a conflict, and writes nothing, when the disk changes under unsaved edits', async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
    act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    await external(store, 'z.mp4 5 6\n')
    expect(api.state.conflict?.diskText).toBe('z.mp4 5 6\n')
    await settle(1000)
    expect(writeCuts).not.toHaveBeenCalled()
  })

  it("keeping my version after a conflict writes it", async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
    act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    await external(store, 'z.mp4 5 6\n')
    act(() => api.dispatch({ type: 'resolveConflict', choice: 'keep' }))
    await settle(400)
    expect(writeCuts).toHaveBeenCalledWith('b.mp4 3 4\n', expect.any(Number))
  })

  it('refreshes the summary when summarize.py writes a new one', async () => {
    const { store } = await mount({ 'a.mp4': 'x' })
    const summary = { version: 1, clips: [{ file: 'a.mp4', duration: 6, width: 1, height: 1, hdr: false, hasAudio: true, scenes: [], transcript: [] }] }
    store.externalWrite('summary.json', JSON.stringify(summary))
    await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
    expect(api.state.summary?.clips).toHaveLength(1)
    expect(api.state.durations['a.mp4']).toBe(6)
  })

  it('stops watching when it unmounts', async () => {
    const store = new MemoryStore({ name: 'trip', files: {} })
    const stop = vi.fn()
    vi.spyOn(store, 'watch').mockReturnValue(stop)
    const { unmount } = render(<ProjectProvider store={store}><Probe /></ProjectProvider>)
    await screen.findByText('ready')
    unmount()
    expect(stop).toHaveBeenCalled()
  })

  describe('fixes from the final review', () => {
    it('sees a rewrite by Claude that lands right after the first read, before watching begins', async () => {
      const { store } = await mount({ 'cuts.txt': 'a.mp4 1 2\n' }, (store) => {
        const read = store.readCuts.bind(store)
        vi.spyOn(store, 'readCuts').mockImplementationOnce(async () => {
          const result = await read()
          store.externalWrite('cuts.txt', 'z.mp4 5 6\n') // Claude writes just after we read
          return result
        })
      })
      expect(api.state.doc.cuts.map((c) => c.file)).toEqual(['a.mp4'])
      await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
      expect(api.state.doc.cuts.map((c) => c.file)).toEqual(['z.mp4'])
    })

    it('raises a conflict instead of overwriting when Claude writes between an edit and its save', async () => {
      const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      store.externalWrite('cuts.txt', 'z.mp4 5 6\n') // before the poll has noticed
      await settle(400)
      expect(api.state.conflict?.diskText).toBe('z.mp4 5 6\n')
      expect((await store.readCuts())?.text).toBe('z.mp4 5 6\n')
      await settle(2000)
      expect(writeCuts).toHaveBeenCalledTimes(1) // no retry loop
    })

    it('shows a failed save, keeps the edits, does not loop, and writes again on Retry', async () => {
      const { writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
      writeCuts.mockRejectedValueOnce(new Error('disk full'))
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      await settle(400)
      expect(api.state.saveError).toEqual({ what: 'cuts', message: 'disk full' })
      expect(api.state.dirty).toBe(true)
      await settle(3000)
      expect(writeCuts).toHaveBeenCalledTimes(1)
      act(() => api.dispatch({ type: 'retrySave' }))
      await settle(400)
      expect(writeCuts).toHaveBeenCalledTimes(2)
      expect(api.state).toMatchObject({ dirty: false, saveError: null })
    })

    it('asks the browser to confirm closing the tab while edits are unsaved', async () => {
      await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
      const closing = () => {
        const event = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }
      expect(closing()).toBe(false)
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      expect(closing()).toBe(true)
      await settle(400)
      expect(closing()).toBe(false)
    })

    it('ignores a save that finishes after another folder was opened', async () => {
      const first = new MemoryStore({ name: 'first', files: { 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' } })
      let finish: (modified: number) => void = () => {}
      vi.spyOn(first, 'writeCuts').mockReturnValue(new Promise<number>((resolve) => (finish = resolve)))
      const second = new MemoryStore({ name: 'second', files: {} })
      const secondWrite = vi.spyOn(second, 'writeCuts')
      const { rerender } = render(<ProjectProvider store={first}><Probe /></ProjectProvider>)
      await screen.findByText('ready')
      vi.useFakeTimers()
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      await settle(400) // the first folder's write is now in flight
      rerender(<ProjectProvider store={second}><Probe /></ProjectProvider>)
      await settle(50)
      expect(api.state.storeName).toBe('second')
      finish(999)
      await settle(2000)
      expect(api.state).toMatchObject({ storeName: 'second', lastModified: null, dirty: false })
      expect(secondWrite).not.toHaveBeenCalled()
    })

    it('shows an invalid reel.settings.json as a problem and does not overwrite it until told to', async () => {
      const { store } = await mount({ 'reel.settings.json': '{"fit":"stretch"}' })
      const writeSettings = vi.spyOn(store, 'writeSettings')
      expect(api.state.settingsError).toMatch(/reel\.settings\.json/)
      act(() => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, maxLength: 45 } }))
      await settle(1000)
      expect(writeSettings).not.toHaveBeenCalled()
      act(() => api.dispatch({ type: 'clearSettingsError' }))
      await settle(400)
      expect(writeSettings).toHaveBeenCalledTimes(1)
      expect(api.state.settingsError).toBeNull()
    })

    it('clears the settings problem when the file is fixed from outside', async () => {
      const { store } = await mount({ 'reel.settings.json': '{"fit":"stretch"}' })
      store.externalWrite('reel.settings.json', '{"fit":"blur"}')
      await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
      expect(api.state.settingsError).toBeNull()
      expect(api.state.settings.fit).toBe('blur')
    })

    it('mentions an invalid summary.json', async () => {
      await mount({ 'summary.json': '{"version": 1, "cli' })
      expect(api.state.summaryError).toMatch(/summary\.json/)
    })
  })

  describe('fixes for the deferred minors', () => {
    it("does not mistake its own write for someone else's while the person keeps editing", async () => {
      const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\nc.mp4 5 6\n' })
      let finish: (modified: number) => void = () => {}
      writeCuts.mockImplementationOnce(async (text: string) => {
        store.externalWrite('cuts.txt', text) // the write lands on disk, but the store has not answered yet
        return new Promise<number>((resolve) => (finish = resolve))
      })
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      await settle(400)
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } })) // edits again meanwhile
      await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
      expect(api.state.conflict).toBeNull()
      finish((await store.readCuts())!.modified)
      await settle(0) // 'saved' lands; React starts the next pause when act() ends
      await settle(400)
      expect(writeCuts).toHaveBeenCalledTimes(2)
      expect((await store.readCuts())?.text).toBe('c.mp4 5 6\n')
      expect(api.state).toMatchObject({ conflict: null, dirty: false })
    })

    it('keeps the edit on screen when cuts.txt is deleted, and writes only when told to', async () => {
      const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\n' })
      store.externalDelete('cuts.txt')
      await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
      expect(api.state.doc.cuts).toHaveLength(1)
      await settle(1000)
      expect(writeCuts).not.toHaveBeenCalled()
      act(() => api.dispatch({ type: 'resolveConflict', choice: 'keep' }))
      await settle(400)
      expect((await store.readCuts())?.text).toBe('a.mp4 1 2\n')
    })

    it('keeps the edit, and says so, when cuts.txt cannot be read after a refused save', async () => {
      const { store } = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
      store.externalWrite('cuts.txt', 'claude.mp4 1 2\n')
      vi.spyOn(store, 'readCuts').mockRejectedValueOnce(new DOMException('The file could not be read', 'NotReadableError'))
      act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
      await settle(400)
      expect(api.state.doc.cuts.map((c) => c.file)).toEqual(['b.mp4'])
      expect(api.state.saveError).toMatchObject({ what: 'cuts' })
      expect((await store.readCuts())?.text).toBe('claude.mp4 1 2\n')
      act(() => api.dispatch({ type: 'retrySave' }))
      await settle(400)
      expect(api.state.conflict?.diskText).toBe('claude.mp4 1 2\n')
    })

    it('knows a clip in a subfolder that the cuts name', async () => {
      await mount({ 'cuts.txt': 'sub/a.mp4 1 2\n', 'sub/a.mp4': 'x', 'b.mp4': 'x' })
      await settle(0)
      expect(api.state.clips).toEqual(['b.mp4', 'sub/a.mp4'])
    })

    it('drops a pending options change, and says so, when reel.settings.json changes on disk first', async () => {
      const { store } = await mount({})
      const writeSettings = vi.spyOn(store, 'writeSettings')
      act(() => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, maxLength: 45 } }))
      store.externalWrite('reel.settings.json', '{"fit":"blur"}')
      await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
      await settle(1000)
      expect(writeSettings).not.toHaveBeenCalled()
      expect(api.state.settings).toMatchObject({ fit: 'blur', maxLength: null })
      expect(api.state.saveError?.what).toBe('settings')
      const closing = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(closing)
      expect(closing.defaultPrevented).toBe(false) // nothing is waiting to be saved
    })

    it('picks up clips added to the folder within a few seconds', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true }) // before render, so the periodic check runs on fake time
      const store = new MemoryStore({ name: 'trip', files: { 'a.mp4': 'v' } })
      render(<ProjectProvider store={store}><Probe /></ProjectProvider>)
      await screen.findByText('ready')
      store.externalWrite('new.mp4', 'v')
      await settle(4000)
      expect(api.state.clips).toEqual(['a.mp4'])
      await settle(1000)
      expect(api.state.clips).toEqual(['a.mp4', 'new.mp4'])
    })

    it('checks for new clips when the window gets focus', async () => {
      const { store } = await mount({ 'a.mp4': 'v' })
      store.externalWrite('new.mp4', 'v')
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(api.state.clips).toEqual(['a.mp4', 'new.mp4'])
    })

    it('waits for reel.mp4 to stop changing before showing it (ffmpeg writes it bit by bit)', async () => {
      const { store } = await mount({})
      const getRenderUrl = vi.spyOn(store, 'getRenderUrl')
      for (let i = 0; i < 3; i++) {
        store.externalWrite('reel.mp4', `part ${i}`)
        await act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(1000) })
      }
      expect(getRenderUrl).not.toHaveBeenCalled()
      expect(api.state.renderUrl).toBeNull()
      await settle(1500)
      expect(getRenderUrl).toHaveBeenCalledTimes(1)
      expect(api.state.renderUrl).toMatch(/^blob:/)
    })

    it('revokes a render URL that arrives after the provider has gone', async () => {
      const store = new MemoryStore({ name: 'trip', files: { 'reel.mp4': 'r' } })
      let answer: (value: { url: string; modified: number }) => void = () => {}
      vi.spyOn(store, 'getRenderUrl').mockReturnValue(new Promise((resolve) => (answer = resolve)))
      const revoke = vi.spyOn(URL, 'revokeObjectURL')
      const { unmount } = render(<ProjectProvider store={store}><Probe /></ProjectProvider>)
      unmount()
      answer({ url: 'blob:late', modified: 1 })
      await act(async () => { await Promise.resolve() })
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:late'))
    })

    it('goes back to the welcome screen with the reason when the folder cannot be read', async () => {
      const store = new MemoryStore({ name: 'gone', files: {} })
      vi.spyOn(store, 'listClips').mockRejectedValue(new DOMException('The folder is gone', 'NotFoundError'))
      render(<ProjectProvider store={store}><Probe /></ProjectProvider>)
      await vi.waitFor(() => expect(api.state.openError).toBe('The folder is gone'))
      expect(api.state.phase).toBe('welcome')
    })

    describe('recent folders', () => {
      const recent = (dir: FakeDirectoryHandle) => ({ name: dir.name, handle: asHandle(dir), openedAt: 1 })
      const phases: string[] = []
      function PhaseLog() {
        const { state } = useProject()
        useEffect(() => { phases.push(state.phase) }, [state.phase])
        return null
      }
      beforeEach(() => { phases.length = 0 })

      it('says so when the person does not allow access', async () => {
        render(<ProjectProvider><Probe /></ProjectProvider>)
        const dir = new FakeDirectoryHandle('trip')
        dir.permission = 'prompt'
        dir.permissionAfterRequest = 'denied'
        await act(async () => { await api.reopenRecent(recent(dir)) })
        expect(api.state.openError).toMatch(/trip/)
        expect(api.state.phase).toBe('welcome')
      })

      it('says so when asking for access throws', async () => {
        render(<ProjectProvider><Probe /></ProjectProvider>)
        const dir = new FakeDirectoryHandle('trip')
        dir.permission = 'prompt'
        vi.spyOn(dir, 'requestPermission').mockRejectedValue(new DOMException('Not allowed now', 'SecurityError'))
        await act(async () => { await api.reopenRecent(recent(dir)) })
        expect(api.state.openError).toBe('Not allowed now')
      })

      it('tries again when the folder clicked failed to open', async () => {
        render(<ProjectProvider><Probe /></ProjectProvider>)
        const dir = new FakeDirectoryHandle('flaky', { 'cuts.txt': 'a.mp4 1 2\n' })
        const values = vi.spyOn(dir, 'values').mockImplementationOnce(() => { throw new Error('disk asleep') })
        await act(async () => { await api.reopenRecent(recent(dir)) })
        await vi.waitFor(() => expect(api.state.openError).toBe('disk asleep'))
        await act(async () => { await api.reopenRecent(recent(dir)) })
        await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
        values.mockRestore()
      })

      it('says the folder has gone, and keeps the edit on screen with no talk of a deleted file', async () => {
        render(<ProjectProvider><Probe /></ProjectProvider>)
        const dir = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 1 2\n' })
        await act(async () => { await api.reopenRecent(recent(dir)) })
        await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
        dir.gone = true
        await vi.waitFor(() => expect(api.state.openError).toMatch(/moved, renamed or deleted/), { timeout: 3000 })
        expect([api.state.conflict, api.state.doc.cuts.length]).toEqual([null, 1])
      })

      it('does nothing when the folder clicked is the one already open', async () => {
        render(<ProjectProvider><Probe /><PhaseLog /></ProjectProvider>)
        const dir = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 1 2\n' })
        await act(async () => { await api.reopenRecent(recent(dir)) })
        await screen.findByText('ready')
        await act(async () => { await api.reopenRecent(recent(dir)) })
        expect(phases).toEqual(['welcome', 'loading', 'ready'])
      })

      it('saves edits still waiting for the pause before switching to another folder', async () => {
        render(<ProjectProvider><Probe /></ProjectProvider>)
        const first = new FakeDirectoryHandle('first', { 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
        await act(async () => { await api.reopenRecent(recent(first)) })
        await screen.findByText('ready')
        act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
        await act(async () => { await api.reopenRecent(recent(new FakeDirectoryHandle('second'))) })
        expect(first.entryOf('cuts.txt')?.text).toBe('b.mp4 3 4\n')
        await vi.waitFor(() => expect(api.state.storeName).toBe('second'))
      })
    })
  })
})

describe('ProjectProvider: transcripts', () => {
  const PATH = 'transcripts/a.mp4.json'
  const json = (text: string, clip = 'a.mp4') =>
    JSON.stringify({ version: 1, clip, size: 1, language: null, words: [{ start: 0, end: 1, text, speaker: null }], peaks: [] })
  const word = (clip = 'a.mp4') => api.state.transcripts[clip]?.words[0].text
  const correct = (text: string, clip = 'a.mp4') => {
    const before = api.state.transcripts[clip]
    act(() => api.dispatch({ type: 'setTranscript', transcript: { ...before, words: [{ ...before.words[0], text }] } }))
  }
  const onDisk = async (store: MemoryStore, clip = 'a.mp4') => (await store.readTranscripts([clip]))[clip]?.words[0].text
  const tickStatus = async (store: MemoryStore, message: string) => {
    store.externalWrite('status.json', JSON.stringify({ state: 'working', message, updated: 1 }))
    await act(async () => {
      store.tick()
      await vi.advanceTimersByTimeAsync(0)
    })
  }
  const withClip = () => mount({ 'a.mp4': 'x', [PATH]: json('hello') })

  it('loads them with the project, for clips in the folder and clips cuts.txt names', async () => {
    await mount({ 'a.mp4': 'x', [PATH]: json('hello'), 'cuts.txt': './sub/b.mp4 1 2\n', 'transcripts/sub/b.mp4.json': json('there', 'sub/b.mp4') })
    await settle(0)
    expect(word()).toBe('hello')
    expect(word('sub/b.mp4')).toBe('there')
  })

  it.each(['__proto__', 'constructor', 'toString'])('takes nothing for a transcript of a clip named %s', async (name) => {
    await mount({ 'a.mp4': 'x', [PATH]: json('hello'), 'cuts.txt': `${name} 0 1\n` })
    await settle(0)
    expect(Object.keys(api.state.transcripts)).toEqual(['a.mp4'])
  })

  it('reads one for a clip named __proto__', async () => {
    await mount({ 'cuts.txt': '__proto__ 0 1\n', 'transcripts/__proto__.json': json('odd', '__proto__') })
    await settle(0)
    expect(Object.keys(api.state.transcripts)).toEqual(['__proto__'])
  })

  it('loads the others when one file cannot be read, and names that one until it can', async () => {
    let broken = true
    const files = { 'a.mp4': 'x', 'b.mp4': 'x', [PATH]: json('hello'), 'transcripts/b.mp4.json': json('there', 'b.mp4') }
    const { store } = await mount(files, (s) => {
      const read = s.readTranscripts.bind(s)
      // one clip's file fails, as a real folder can (no permission, say)
      vi.spyOn(s, 'readTranscripts').mockImplementation((clips, unreadable) => {
        if (!broken) return read(clips, unreadable)
        unreadable?.('b.mp4')
        return read(clips.filter((clip) => clip !== 'b.mp4'), unreadable)
      })
    })
    await settle(0)
    expect(word()).toBe('hello')
    expect(api.state.transcriptError).toContain('transcripts/b.mp4.json')
    expect(api.state.transcriptError).not.toContain('a.mp4')
    broken = false
    await tickStatus(store, 'Rendering')
    expect(word('b.mp4')).toBe('there')
    expect(api.state.transcriptError).toBeNull()
  })

  it('reads them again when the render command says something new', async () => {
    const { store } = await mount({ 'a.mp4': 'x' })
    await settle(0)
    expect(api.state.transcripts).toEqual({})
    store.externalWrite(PATH, json('hello'))
    await tickStatus(store, 'Transcribing 1 of 1')
    expect(word()).toBe('hello')
  })

  it('loads them again after another folder is opened', async () => {
    const first = new MemoryStore({ name: 'first', files: { 'a.mp4': 'x', [PATH]: json('one') } })
    const second = new MemoryStore({ name: 'second', files: { 'a.mp4': 'x', [PATH]: json('two') } })
    const { rerender } = render(<ProjectProvider store={first}><Probe /></ProjectProvider>)
    await vi.waitFor(() => expect(word()).toBe('one'))
    rerender(<ProjectProvider store={second}><Probe /></ProjectProvider>)
    await vi.waitFor(() => expect(word()).toBe('two'))
    expect(api.state.storeName).toBe('second')
  })

  it('writes a correction after the same pause as settings', async () => {
    const { store } = await withClip()
    await settle(0)
    correct('howdy')
    await settle(399)
    expect(await onDisk(store)).toBe('hello')
    await settle(1)
    expect(await onDisk(store)).toBe('howdy')
    correct('hiya') // on top of our own write: not mistaken for someone else's
    await settle(400)
    expect(await onDisk(store)).toBe('hiya')
    expect(api.state.saveError).toBeNull()
  })

  it('keeps corrections to two clips made within one pause', async () => {
    const { store } = await mount({ 'a.mp4': 'x', 'b.mp4': 'x', [PATH]: json('hello'), 'transcripts/b.mp4.json': json('there', 'b.mp4') })
    await settle(0)
    correct('one')
    correct('two', 'b.mp4')
    await settle(400)
    expect(await onDisk(store)).toBe('one')
    expect(await onDisk(store, 'b.mp4')).toBe('two')
  })

  it('keeps a correction that is waiting to be written when the files are read again', async () => {
    const { store } = await withClip()
    await settle(0)
    correct('howdy')
    await tickStatus(store, 'Rendering')
    expect(word()).toBe('howdy')
    await settle(400)
    expect(await onDisk(store)).toBe('howdy')
  })

  it.each([
    ['before the app has read it again', false],
    ['and is read again during the pause', true],
  ])('lets the file win, and says so, when it changes under a correction %s', async (_, reread) => {
    const { store } = await withClip()
    await settle(0)
    correct('mine')
    store.externalWrite(PATH, json('theirs'))
    if (reread) await tickStatus(store, 'Transcribing')
    await settle(400)
    expect(await onDisk(store)).toBe('theirs')
    expect(word()).toBe('theirs')
    expect(api.state.saveError).toEqual({ what: 'transcript', message: expect.stringContaining('transcripts/a.mp4.json changed on disk') })
  })

  it('reports a failed write, keeps the correction, and saves it with the next one', async () => {
    const { store } = await withClip()
    await settle(0)
    const write = vi.spyOn(store, 'writeTranscript').mockRejectedValueOnce(new Error('disk full'))
    correct('howdy')
    await settle(400)
    expect(api.state.saveError).toEqual({ what: 'transcript', message: 'transcripts/a.mp4.json (disk full)', retry: true })
    await tickStatus(store, 'Rendering')
    expect(word()).toBe('howdy')
    correct('hiya')
    await settle(400)
    expect(write).toHaveBeenCalledTimes(2)
    expect(await onDisk(store)).toBe('hiya')
    expect(api.state.saveError).toBeNull()
  })

  const both = () =>
    mount({ 'a.mp4': 'x', 'b.mp4': 'x', [PATH]: json('hello'), 'transcripts/b.mp4.json': json('there', 'b.mp4') })
  /** Every write of b.mp4's transcript fails until the returned spy is restored. */
  const failB = (store: MemoryStore) => {
    const write = store.writeTranscript.bind(store)
    return vi.spyOn(store, 'writeTranscript').mockImplementation(async (transcript, replaces) => {
      if (transcript.clip === 'b.mp4') throw new Error('disk full')
      await write(transcript, replaces)
    })
  }
  const notSaved = { what: 'transcript', message: 'transcripts/b.mp4.json (disk full)', retry: true }

  it('names the file that was not saved when another was, and Retry writes it', async () => {
    const { store } = await both()
    await settle(0)
    const spy = failB(store)
    correct('two', 'b.mp4') // fails first: the good write after it must not hide that
    correct('one')
    await settle(400)
    expect(await onDisk(store)).toBe('one')
    expect(api.state.saveError).toEqual(notSaved)
    correct('uno') // nor must a new correction, to another clip
    await settle(400)
    expect(api.state.saveError).toEqual(notSaved)
    spy.mockRestore()
    act(() => api.dispatch({ type: 'retrySave' }))
    await settle(0)
    expect(await onDisk(store, 'b.mp4')).toBe('two')
    expect(api.state.saveError).toBeNull()
  })

  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('asks before the tab closes while a correction is waiting or has failed', async () => {
    const { store } = await withClip()
    await settle(0)
    expect(leaving()).toBe(false)
    correct('howdy')
    expect(leaving()).toBe(true)
    await settle(400)
    expect(leaving()).toBe(false)
    vi.spyOn(store, 'writeTranscript').mockRejectedValueOnce(new Error('disk full'))
    correct('hiya')
    await settle(400)
    expect(leaving()).toBe(true)
  })

  it.each([
    ['in the main clip', 'a.mp4', 'Ann'],
    ['that has another main one', 'b.mp4', 'Speaker 1'],
  ])('lets the cameras follow a speaker renamed %s', async (_, main, name) => {
    const angles = [{ file: main, speaker: 'Speaker 1' }, { file: 'c.mp4', speaker: null }]
    const transcript = JSON.parse(json('hello'))
    transcript.words[0].speaker = 'Speaker 1'
    const { store } = await mount({ [PATH]: JSON.stringify(transcript), 'a.mp4': 'x', 'reel.settings.json': JSON.stringify({ angles }) })
    await settle(0)
    act(() => api.dispatch({ type: 'setTranscript', transcript: renameSpeaker(api.state.transcripts['a.mp4'], 'Speaker 1', 'Ann') }))
    expect(api.state.settings.angles[0].speaker).toBe(name)
    await settle(400)
    expect((await store.readSettings())?.angles[0].speaker).toBe(name)
  })

  describe('when another folder is opened', () => {
    const recent = (dir: FakeDirectoryHandle) => ({ name: dir.name, handle: asHandle(dir), openedAt: 1 })
    /** A folder on the fake file system, opened, with a correction still waiting for the pause. */
    const corrected = async () => {
      render(<ProjectProvider><Probe /></ProjectProvider>)
      const first = new FakeDirectoryHandle('first', { 'a.mp4': 'x' })
      first.externalWrite(PATH, json('hello'))
      await act(async () => { await api.reopenRecent(recent(first)) })
      await vi.waitFor(() => expect(word()).toBe('hello'))
      correct('howdy')
      return first
    }
    const openSecond = () => act(async () => { await api.reopenRecent(recent(new FakeDirectoryHandle('second'))) })

    it.each([true, false])('asks before dropping what is typed in a title box (open anyway: %s)', async (leave) => {
      const layer: TitleLayer = { id: 't', file: 'a.mp4', start: 0, end: 1, kind: 'title', text: '', subtitle: null, style: 'headline' }
      /** An open title box with something typed, as the script keeps it. */
      function Box() {
        const kept = useKeptLayer()
        useEffect(() => kept.keep({ layer, draft: { ...layer, text: 'typed' }, isNew: true }), [kept])
        return null
      }
      const view = render(<ProjectProvider><Probe /></ProjectProvider>)
      await act(async () => { await api.reopenRecent(recent(new FakeDirectoryHandle('first'))) })
      await vi.waitFor(() => expect(api.state.storeName).toBe('first'))
      view.rerender(<ProjectProvider><Probe /><Box /></ProjectProvider>)
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(leave)
      await openSecond()
      expect(confirm).toHaveBeenCalledWith('The title you are adding is not saved. Leave it and lose what you typed?')
      await vi.waitFor(() => expect(api.state.storeName).toBe(leave ? 'second' : 'first'))
      confirm.mockRestore()
    })
    const onFirst = async (first: FakeDirectoryHandle) =>
      (await (await (await first.getDirectoryHandle('transcripts')).getFileHandle('a.mp4.json')).getFile()).text()

    it('writes a correction still waiting before switching', async () => {
      const first = await corrected()
      await openSecond()
      expect(await onFirst(first)).toContain('howdy')
      await vi.waitFor(() => expect(api.state.storeName).toBe('second'))
    })

    it.each([true, false])('asks before losing a correction that cannot be written (open anyway: %s)', async (leave) => {
      const first = await corrected()
      vi.spyOn(first, 'getDirectoryHandle').mockRejectedValue(new DOMException('disk full', 'QuotaExceededError'))
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(leave)
      await openSecond()
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining('transcripts/a.mp4.json'))
      await vi.waitFor(() => expect(api.state.storeName).toBe(leave ? 'second' : 'first'))
      confirm.mockRestore()
    })
  })
})

describe('ProjectProvider: undo and redo keys', () => {
  const press = (target: Element | Window, key: string, modifiers: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
    act(() => {
      target.dispatchEvent(event)
    })
    return event
  }
  const edited = async () => {
    const mounted = await mount({ 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' })
    act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    return mounted
  }

  it.each([{ metaKey: true }, { ctrlKey: true }])('undoes with Cmd or Ctrl+Z and redoes with Shift too (%o)', async (modifier) => {
    const { store } = await edited()
    await settle(400)
    expect(press(window, 'z', modifier).defaultPrevented).toBe(true)
    await settle(400)
    expect((await store.readCuts())?.text).toBe('a.mp4 1 2\nb.mp4 3 4\n')
    press(window, 'Z', { ...modifier, shiftKey: true })
    expect(api.state.doc.cuts).toHaveLength(1)
  })

  it.each(['<input type="text">', '<textarea></textarea>'])('leaves the keys to %s', async (field) => {
    await edited()
    document.body.insertAdjacentHTML('beforeend', field)
    const target = document.body.lastElementChild!
    expect(press(target, 'z', { metaKey: true }).defaultPrevented).toBe(false)
    expect(api.state.doc.cuts).toHaveLength(1)
    target.remove()
  })

  it('still undoes from a tick box, and ignores Z on its own', async () => {
    await edited()
    press(window, 'z', {})
    expect(api.state.doc.cuts).toHaveLength(1)
    document.body.insertAdjacentHTML('beforeend', '<input type="checkbox">')
    const box = document.body.lastElementChild!
    press(box, 'z', { metaKey: true })
    expect(api.state.doc.cuts).toHaveLength(2)
    box.remove()
  })
})

describe('ProjectProvider: layers', () => {
  const title = (id: string): Layer => ({ id, file: 'a.mp4', start: 0, end: 1, kind: 'title', text: id, subtitle: null, style: 'headline' })
  const file = (...ids: string[]) => JSON.stringify({ version: 1, layers: ids.map(title) })
  const ids = () => api.state.layers.map((layer) => layer.id)
  const tick = (store: MemoryStore) => act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
  const set = (...wanted: string[]) => act(() => api.dispatch({ type: 'setLayers', layers: wanted.map(title) }))
  const onDisk = async (store: MemoryStore) => (await store.readLayers())?.layers.map((layer) => layer.id)
  const closes = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return !event.defaultPrevented
  }

  it('loads them, and writes a change after the pause, asking before the tab closes until then', async () => {
    const { store, writeCuts } = await mount({ 'cuts.txt': 'a.mp4 1 2\n', 'layers.json': file('t') })
    expect(ids()).toEqual(['t'])
    set('t', 'u')
    expect(closes()).toBe(false)
    await settle(400)
    expect(await onDisk(store)).toEqual(['t', 'u'])
    expect(closes()).toBe(true)
    expect(writeCuts).not.toHaveBeenCalled()
  })

  it('writes no file when there are no layers', async () => {
    const { store } = await mount({ 'cuts.txt': 'a.mp4 1 2\n' })
    await settle(1000)
    expect(await store.readLayers()).toBeNull()
  })

  it('shows a change made outside', async () => {
    const { store } = await mount({})
    store.externalWrite('layers.json', file('z'))
    await tick(store)
    expect(ids()).toEqual(['z'])
  })

  it('does not write over a change made just before the save', async () => {
    const { store } = await mount({ 'layers.json': file('t') })
    set('mine')
    store.externalWrite('layers.json', file('theirs'))
    await settle(400)
    expect(await onDisk(store)).toEqual(['theirs'])
    expect(api.state.layersConflict?.layers.map((l) => l.id)).toEqual(['theirs'])
    expect(ids()).toEqual(['mine'])
  })

  it('says why an invalid file is not used, and leaves it alone', async () => {
    const { store } = await mount({ 'layers.json': '{"version":1,' })
    expect(api.state.layersError).toMatch(/layers\.json/)
    set('mine')
    await settle(1000)
    expect(api.state.layers).toEqual([])
    store.externalWrite('layers.json', file('fixed'))
    await tick(store)
    expect(api.state.layersError).toBeNull()
    expect(ids()).toEqual(['fixed'])
  })

  it('keeps a change it could not save, and writes it on Retry', async () => {
    const { store } = await mount({})
    vi.spyOn(store, 'writeLayers').mockRejectedValueOnce(new Error('disk full'))
    set('mine')
    await settle(400)
    expect(api.state.layersSaveError).toBe('disk full')
    expect(closes()).toBe(false)
    act(() => api.dispatch({ type: 'retrySave' }))
    await settle(400)
    expect(await onDisk(store)).toEqual(['mine'])
  })

  it('writes what is waiting before another folder is opened', async () => {
    render(<ProjectProvider><Probe /></ProjectProvider>)
    const first = new FakeDirectoryHandle('first', { 'layers.json': file('t') })
    const recent = (dir: FakeDirectoryHandle) => ({ name: dir.name, handle: asHandle(dir), openedAt: 1 })
    await act(async () => { await api.reopenRecent(recent(first)) })
    await screen.findByText('ready')
    act(() => api.dispatch({ type: 'setLayers', layers: [title('u')] }))
    await act(async () => { await api.reopenRecent(recent(new FakeDirectoryHandle('second'))) })
    expect(first.entryOf('layers.json')?.text).toContain('"u"')
  })
})

describe('ProjectProvider: versions', () => {
  const FILES = {
    'cuts.txt': 'a.mp4 0 5\n', 'a.mp4': 'video', 'reel.settings.json': '{"fit":"blur"}', 'reel.mp4': 'main',
    'shorts/teaser.txt': 'a.mp4 1 2\n', 'shorts/teaser.settings.json': '{"fit":"crop","captions":true}',
  }
  const open = (name: string | null) => act(async () => {
    const done = api.openVersion(name)
    await vi.advanceTimersByTimeAsync(0)
    await done
  })
  const arrived = async () => {
    vi.useRealTimers()
    await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
    vi.useFakeTimers()
  }
  const text = async (store: MemoryStore, name: string | null = null) => (await (name ? store.forShort(name) : store).readCuts())?.text
  const trim = (end: number) => act(async () => api.dispatch({ type: 'edit', edit: { op: 'trim', index: 0, patch: { end } } }))
  const shown = () => api.state.doc.cuts.map((cut) => [cut.start, cut.end])
  const transcript = (speaker: string): Transcript => ({
    version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [], words: [{ start: 1.2, end: 1.6, text: 'hello', speaker }],
  })

  it('lists the shorts and opens one with its own cuts and options', async () => {
    await mount(FILES)
    expect([api.state.version, api.state.shorts]).toEqual([null, ['teaser']])
    await open('teaser')
    await arrived()
    expect([api.state.version, api.state.storeName, api.store?.short]).toEqual(['teaser', 'trip', 'teaser'])
    expect(shown()).toEqual([[1, 2]])
    expect([api.state.settings.fit, api.state.settings.captions]).toEqual(['crop', true])
    await open(null)
    await arrived()
    expect([api.state.version, shown()]).toEqual([null, [[0, 5]]])
  })

  it('writes what was waiting before it switches, to the version it was made in', async () => {
    const { store } = await mount(FILES)
    await open('teaser')
    await arrived()
    await trim(3)
    await act(async () => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, fit: 'blur', studioSound: true } }))
    await open(null)
    await arrived()
    expect(await text(store, 'teaser')).toBe('a.mp4 0:01.00 0:03.00\n')
    expect((await store.forShort('teaser').readSettings())?.studioSound).toBe(true)
    expect(await text(store)).toBe('a.mp4 0 5\n')
    expect((await store.readSettings())?.studioSound).toBe(false)
    await settle(2000)
    expect(await text(store)).toBe('a.mp4 0 5\n')
  })

  it('keeps each version its own undo history', async () => {
    const { store } = await mount(FILES)
    await trim(4)
    await open('teaser')
    await arrived()
    await act(async () => api.dispatch({ type: 'undo' }))
    await settle(1000)
    expect([shown(), await text(store, 'teaser')]).toEqual([[[1, 2]], 'a.mp4 1 2\n'])
    expect(await text(store)).toBe('a.mp4 0:00.00 0:04.00\n')
  })

  it.each([
    ['cuts.txt', (store: MemoryStore) => vi.spyOn(store, 'writeCuts').mockRejectedValue(new Error('disk full')),
      () => api.dispatch({ type: 'edit', edit: { op: 'trim', index: 0, patch: { end: 4 } } })],
    ['reel.settings.json', (store: MemoryStore) => vi.spyOn(store, 'writeSettings').mockRejectedValue(new Error('disk full')),
      () => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, fit: 'crop' as const } })],
    ['layers.json', (store: MemoryStore) => vi.spyOn(store, 'writeLayers').mockRejectedValue(new Error('disk full')),
      () => api.dispatch({ type: 'setLayers', layers: [{ id: '1', file: 'a.mp4', start: 0, end: 1, kind: 'title', text: 'Hi', subtitle: null, style: 'headline' } as TitleLayer] })],
  ])('stays, and says why, when %s cannot be written', async (file, fail, change) => {
    const { store } = await mount(FILES)
    fail(store)
    await act(async () => change())
    await open('teaser')
    expect([api.state.version, api.state.phase]).toEqual([null, 'ready'])
    expect(api.state.openError).toBe(`Still on the main video. ${file} could not be saved (disk full).`)
  })

  it('stays when a correction cannot be written', async () => {
    const { store } = await mount({ ...FILES, 'transcripts/a.mp4.json': JSON.stringify(transcript('Ann')) })
    vi.spyOn(store, 'writeTranscript').mockRejectedValue(new Error('disk full'))
    await settle(0)
    await act(async () => api.dispatch({ type: 'setTranscript', transcript: transcript('Bea') }))
    await open('teaser')
    expect(api.state.version).toBeNull()
    expect(api.state.openError).toContain('transcripts/a.mp4.json')
  })

  it('stays while cuts.txt is in conflict', async () => {
    const { store } = await mount(FILES)
    await trim(4)
    await external(store, 'a.mp4 0 2\n')
    await open('teaser')
    expect(api.state.version).toBeNull()
    expect(api.state.openError).toContain('cuts.txt changed on disk')
    expect(await text(store)).toBe('a.mp4 0 2\n')
  })

  it('waits for a save that is under way, and does not take it for someone else\'s', async () => {
    const { store } = await mount(FILES)
    const write = store.writeCuts.bind(store)
    let answer = () => {}
    vi.spyOn(store, 'writeCuts').mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return write(...args)
    })
    await trim(4)
    await settle(500) // the pause is over: the write is under way
    await trim(3)
    let done!: Promise<void>
    await act(async () => {
      done = api.openVersion('teaser')
    })
    expect(api.state.version).toBeNull()
    await act(async () => {
      answer()
      await done
    })
    await arrived()
    expect([api.state.version, api.state.conflict]).toEqual(['teaser', null])
    expect(await text(store)).toBe('a.mp4 0:00.00 0:03.00\n')
  })

  it('writes the editing plan first, and keeps it for another try when that fails', async () => {
    const store = new MemoryStore({ name: 'trip', files: FILES })
    render(
      <ProjectProvider store={store}>
        <Probe />
        <PlanBox />
      </ProjectProvider>,
    )
    await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
    await vi.waitFor(() => expect(screen.getByRole('textbox', { name: 'Editing plan' })).toBeEnabled())
    const write = vi.spyOn(store, 'writePlan').mockRejectedValueOnce(new Error('disk full'))
    fireEvent.change(screen.getByRole('textbox', { name: 'Editing plan' }), { target: { value: 'open on the boat' } })
    await act(() => api.openVersion('teaser'))
    expect([api.state.version, api.state.openError]).toEqual([null, 'Still on the main video. plan.txt could not be saved.'])
    await act(() => api.openVersion('teaser'))
    await vi.waitFor(() => expect(api.state.version).toBe('teaser'))
    expect((await store.readPlan())?.text).toBe('open on the boat')
    expect(write).toHaveBeenCalled()
  })

  it('asks before a half-typed box is left, as when another folder is opened', async () => {
    await mount(FILES)
    let kept!: ReturnType<typeof useKeptLayer>
    function Box() {
      const holder = useKeptLayer()
      useEffect(() => {
        kept = holder
      })
      return null
    }
    const box = render(<Box />)
    const layer: TitleLayer = { id: '1', file: 'a.mp4', start: 0, end: 1, kind: 'title', text: '', subtitle: null, style: 'headline' }
    kept.keep({ layer, draft: { ...layer, text: 'Maria' }, isNew: true })
    vi.stubGlobal('confirm', vi.fn(() => false))
    await open('teaser')
    expect(api.state.version).toBeNull()
    box.unmount()
    vi.unstubAllGlobals()
  })

  it('renames a speaker in the cameras of every version', async () => {
    const cameras = JSON.stringify({ angles: [{ file: 'a.mp4', speaker: null }, { file: 'b.mp4', speaker: 'Ann' }] })
    const { store } = await mount({
      ...FILES, 'reel.settings.json': cameras, 'shorts/teaser.settings.json': cameras,
      'transcripts/a.mp4.json': JSON.stringify(transcript('Ann')),
    })
    await settle(0)
    await act(async () => api.dispatch({ type: 'setTranscript', transcript: transcript('Maria') }))
    await settle(1000)
    expect((await store.readSettings())?.angles[1].speaker).toBe('Maria')
    expect((await store.forShort('teaser').readSettings())?.angles[1].speaker).toBe('Maria')
  })

  it('does not switch to a short that has gone', async () => {
    const { store } = await mount(FILES)
    store.externalDelete('shorts/teaser.txt')
    await open('teaser')
    expect(api.state.version).toBeNull()
    expect(api.state.openError).toContain('shorts/teaser.txt is not there')
  })
})

describe('ProjectProvider: while recording', () => {
  afterEach(() => switchBlockers.clear())

  it('opens neither another version nor another folder, and says why', async () => {
    await mount({ 'cuts.txt': 'a.mp4 0 1\n', 'shorts/teaser.txt': 'a.mp4 0 1\n' })
    vi.useRealTimers()
    const picker = vi.fn()
    vi.stubGlobal('showDirectoryPicker', picker)
    switchBlockers.add({})
    await act(() => api.openVersion('teaser'))
    expect(api.state.version).toBeNull()
    expect(api.state.openError).toMatch(/stop the recording first/i)
    await act(() => api.openFolder())
    expect(picker).not.toHaveBeenCalled()
    switchBlockers.clear()
    await act(() => api.openVersion('teaser'))
    await vi.waitFor(() => expect(api.state.version).toBe('teaser'))
    vi.unstubAllGlobals()
  })
})

describe('ProjectProvider: a slow disk while something else is opened', () => {
  const recent = (dir: FakeDirectoryHandle) => ({ name: dir.name, handle: asHandle(dir), openedAt: 1 })
  const openFirst = async (files: Record<string, string>) => {
    render(<ProjectProvider><Probe /></ProjectProvider>)
    const first = new FakeDirectoryHandle('first', files)
    await act(async () => { await api.reopenRecent(recent(first)) })
    await vi.waitFor(() => expect(api.state.phase).toBe('ready'))
    return first
  }
  /** The next write of `method` waits until the returned function is called. */
  const hold = (method: 'writeCuts' | 'writeTranscript') => {
    const store = api.store!
    const write = (store[method] as (...args: unknown[]) => Promise<unknown>).bind(store)
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    vi.spyOn(store, method).mockImplementationOnce((async (...args: unknown[]) => {
      await gate
      return write(...args)
    }) as never)
    return () => release()
  }
  const remove = () => act(async () => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
  const pause = (ms = 500) => act(() => new Promise((resolve) => setTimeout(resolve, ms)))
  const second = () => recent(new FakeDirectoryHandle('second'))
  const CUTS = 'a.mp4 1 2\nb.mp4 3 4\nc.mp4 5 6\n'
  afterEach(() => vi.restoreAllMocks())

  it('writes the newer edit after the autosave under way, not before it', async () => {
    const first = await openFirst({ 'cuts.txt': CUTS })
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const release = hold('writeCuts')
    await remove()
    await pause() // the autosave is under way
    await remove()
    let done!: Promise<void>
    await act(async () => { done = api.reopenRecent(second()) })
    await act(async () => { release(); await done })
    await vi.waitFor(() => expect(api.state.storeName).toBe('second'))
    expect(first.entryOf('cuts.txt')?.text).toBe('c.mp4 5 6\n')
    expect(confirm).not.toHaveBeenCalled()
  })

  it('writes an edit made while a correction was still being written', async () => {
    const word = { start: 1, end: 1.5, text: 'hello', speaker: null }
    const transcript: Transcript = { version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [], words: [word] }
    const first = await openFirst({ 'cuts.txt': CUTS, 'a.mp4': 'x' })
    const release = hold('writeTranscript')
    await act(async () => api.dispatch({ type: 'setTranscript', transcript }))
    let done!: Promise<void>
    await act(async () => { done = api.reopenRecent(second()) })
    await remove()
    await act(async () => { release(); await done })
    await vi.waitFor(() => expect(api.state.storeName).toBe('second'))
    expect(first.entryOf('cuts.txt')?.text).toBe('b.mp4 3 4\nc.mp4 5 6\n')
  })

  it('asks before leaving options it cannot write', async () => {
    await openFirst({ 'cuts.txt': CUTS })
    vi.spyOn(api.store!, 'writeSettings').mockRejectedValue(new Error('disk full'))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await act(async () => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, fit: 'blur' } }))
    await act(async () => { await api.reopenRecent(second()) })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('reel.settings.json could not be saved (disk full)'))
    expect(api.state.storeName).toBe('first')
  })
})

describe('ProjectProvider: closing the tab', () => {
  const closing = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('asks while the editing plan is waiting to be written, or could not be', async () => {
    const store = new MemoryStore({ name: 'trip', files: {} })
    render(<ProjectProvider store={store}><Probe /><PlanBox /></ProjectProvider>)
    const box = () => screen.getByRole('textbox', { name: 'Editing plan' })
    await vi.waitFor(() => expect(box()).toBeEnabled())
    vi.useFakeTimers()
    expect(closing()).toBe(false)
    vi.spyOn(store, 'writePlan').mockRejectedValueOnce(new Error('disk full'))
    fireEvent.change(box(), { target: { value: 'open on the boat' } })
    expect(closing()).toBe(true)
    await settle(600)
    expect(closing()).toBe(true)
    fireEvent.change(box(), { target: { value: 'open on the boat!' } })
    await settle(600)
    expect(closing()).toBe(false)
  })

  it('asks while changed options are waiting to be written', async () => {
    await mount({})
    act(() => api.dispatch({ type: 'setSettings', settings: { ...api.state.settings, fit: 'blur' } }))
    expect(closing()).toBe(true)
    await settle(400)
    expect(closing()).toBe(false)
  })
})

describe('ProjectProvider: a file put back with a time the app had replaced', () => {
  const title = (id: string): Layer => ({ id, file: 'a.mp4', start: 0, end: 1, kind: 'title', text: id, subtitle: null, style: 'headline' })
  const look = (store: MemoryStore) => act(async () => { store.tick(); await vi.advanceTimersByTimeAsync(0) })
  const cuts = 'a.mp4 1 2\nb.mp4 3 4\nc.mp4 5 6\n'
  const remove = () => act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))

  /** Two saves of cuts.txt; then the copy made after the first is moved back over it. */
  async function putBack() {
    const { store } = await mount({ 'cuts.txt': cuts })
    remove()
    await settle(400)
    const copy = (await store.readCuts())!
    await look(store)
    remove()
    await settle(400)
    await look(store)
    store.externalWrite('cuts.txt', copy.text, copy.modified)
    return { store }
  }

  it('saves the next edit of cuts.txt', async () => {
    const { store } = await putBack()
    await look(store)
    expect(api.state.doc.cuts.map((each) => each.file)).toEqual(['b.mp4', 'c.mp4'])
    remove()
    await settle(400)
    expect((await store.readCuts())?.text).toBe('c.mp4 5 6\n')
    expect(api.state.dirty).toBe(false)
    expect(api.state.conflict).toBeNull()
  })

  it('asks, then saves what is kept, when the edit is made before the folder is looked at', async () => {
    const { store } = await putBack()
    remove()
    await settle(400)
    expect((await store.readCuts())?.text).toBe('b.mp4 3 4\nc.mp4 5 6\n') // not written over without asking
    expect(api.state.conflict?.diskText).toBe('b.mp4 3 4\nc.mp4 5 6\n')
    act(() => api.dispatch({ type: 'resolveConflict', choice: 'keep' }))
    await settle(400)
    expect((await store.readCuts())?.text).toBe('')
    expect(api.state.dirty).toBe(false)
  })

  it('takes none of its own quick writes for someone else\'s, looking at the folder while one is under way', async () => {
    const { store } = await mount({ 'cuts.txt': cuts })
    const write = store.writeCuts.bind(store)
    let release = () => {}
    vi.spyOn(store, 'writeCuts').mockImplementationOnce(async (text, expected) => {
      const modified = await write(text, expected) // on disk, but not yet answered
      await new Promise<void>((resolve) => (release = resolve))
      return modified
    })
    remove()
    await settle(400)
    await look(store)
    remove()
    await settle(400) // the second write waits its turn, still expecting the time from before the first
    await act(async () => release())
    await look(store)
    await settle(400)
    expect((await store.readCuts())?.text).toBe('c.mp4 5 6\n')
    expect(api.state.conflict).toBeNull()
    expect(api.state.dirty).toBe(false)
  })

  it.each(['looked at', 'not yet looked at'])('saves layers.json too, the folder %s before the next change', async (when) => {
    const { store } = await mount({})
    const set = (id: string) => act(() => api.dispatch({ type: 'setLayers', layers: [title(id)] }))
    const onDisk = async () => (await store.readLayers())!.layers.map((layer) => layer.id)
    set('first')
    await settle(400)
    const { modified } = (await store.readLayers())!
    await look(store)
    set('second')
    await settle(400)
    await look(store)
    store.externalWrite('layers.json', JSON.stringify({ version: 1, layers: [title('first')] }), modified)
    if (when === 'looked at') await look(store)
    set('third')
    await settle(400)
    if (when !== 'looked at') {
      expect(await onDisk()).toEqual(['first'])
      act(() => api.dispatch({ type: 'resolveLayersConflict', choice: 'keep' }))
      await settle(400)
    }
    expect(await onDisk()).toEqual(['third'])
    expect(api.state.layersDirty).toBe(false)
  })
})
