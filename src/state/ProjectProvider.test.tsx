import { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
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

async function mount(files: Record<string, string>) {
  const store = new MemoryStore({ name: 'trip', files })
  const writeCuts = vi.spyOn(store, 'writeCuts')
  render(
    <ProjectProvider store={store}>
      <Probe />
    </ProjectProvider>,
  )
  await screen.findByText('ready')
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
    expect(writeCuts).toHaveBeenCalledWith('a.mp4 0:01.00 0:02.00\nb.mp4 0:03.00 0:04.00\n')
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
    expect(writeCuts).toHaveBeenCalledWith('b.mp4 0:03.00 0:04.00\n')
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
})
