import { act, renderHook } from '@testing-library/react'
import { MemoryStore } from '../store/MemoryStore'
import { FakeRecorder, fakeMedia } from '../test/fakeMedia'
import { switchBlockers } from './beforeSwitch'
import { useRecorder } from './useRecorder'

const AT = '2026-12-22 14.03'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 22, 14, 3, 30))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function setup(store = new MemoryStore({ name: 'trip', files: {} }), types?: string[]) {
  const media = fakeMedia(types)
  const onSaved = vi.fn()
  const hook = renderHook(() => useRecorder(store, onSaved))
  const run = (what: () => unknown) => act(async () => void (await what()))
  const start = (source: 'camera' | 'screen' | 'both') => run(() => hook.result.current.start({ source }))
  const stop = () => run(() => hook.result.current.stop())
  const give = (...texts: string[]) => run(() => texts.forEach((text) => FakeRecorder.made.forEach((each) => each.give(text))))
  const live = () => media.tracks.filter((track) => track.readyState === 'live').map((track) => track.label)
  return { store, media, onSaved, hook, run, start, stop, give, live, state: () => hook.result.current.state }
}

/** What each file holds, by name: the store keeps text, so a recording's pieces can be read back. */
const files = async (store: MemoryStore) => {
  const found: Record<string, string> = {}
  const spy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:read')
  for (const name of await store.listClips()) {
    await store.getClipUrl(name)
    found[name] = await (spy.mock.lastCall![0] as Blob).text()
  }
  spy.mockRestore()
  return found
}

/** A store whose recordings fail to write, or to close, for files of one kind. */
function failing(kind: string, at: 'write' | 'close' | 'write and close') {
  const store = new MemoryStore({ name: 'trip', files: {} })
  const create = store.createRecording.bind(store)
  store.createRecording = async (name) => {
    const made = await create(name)
    if (!made.name.startsWith(kind)) return made
    const full = async () => {
      throw new DOMException('The disk is full', 'QuotaExceededError')
    }
    let writes = 0
    return {
      ...made,
      write: at === 'close' ? made.write : (chunk: Blob) => (writes++ ? full() : made.write(chunk)),
      close: at === 'write' ? made.close : full,
    }
  }
  return store
}

describe('useRecorder', () => {
  it('says so when a camera that was only being looked at is pulled out', async () => {
    const { media, hook, run, live, state } = setup()
    await run(() => hook.result.current.prepare('camera'))
    expect(state().phase).toBe('ready')
    await run(() => media.tracks.find((track) => track.label === 'camera')!.end())
    expect(state()).toMatchObject({ phase: 'idle', preview: null, problem: 'The camera or microphone was disconnected.' })
    expect(live()).toEqual([])
  })

  it('writes the pieces to the folder in order, under the local time, and releases the camera on stop', async () => {
    const { store, onSaved, start, stop, give, live, state } = setup()
    await start('camera')
    expect(state().phase).toBe('recording')
    expect(await store.listClips()).toEqual([])
    await give('one ', 'two ')
    await stop()
    expect(await files(store)).toEqual({ [`camera ${AT}.mp4`]: 'one two end' })
    expect(onSaved).toHaveBeenCalledExactlyOnceWith({ camera: `camera ${AT}.mp4` }, false)
    expect(live()).toEqual([])
    expect(state()).toMatchObject({ phase: 'idle', preview: null, problem: null })
  })

  it('records the screen and the camera to two files, both with the microphone, the screen first', async () => {
    const { store, media, onSaved, start, stop } = setup()
    await start('both')
    expect(media.getDisplayMedia).toHaveBeenCalledBefore(media.getUserMedia) // only allowed straight from the click
    expect(FakeRecorder.made.map((each) => each.stream.getTracks().map((track) => track.label))).toEqual([
      ['screen', 'mic'],
      ['camera', 'mic'],
    ])
    await stop()
    expect(await store.listClips()).toEqual([`camera ${AT}.mp4`, `screen ${AT}.mp4`])
    expect(onSaved).toHaveBeenCalledWith({ screen: `screen ${AT}.mp4`, camera: `camera ${AT}.mp4` }, false)
  })

  it('records the screen alone with the microphone, without asking for the camera', async () => {
    const { media, start } = setup()
    await start('screen')
    expect(media.getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: true })
  })

  it('records WebM where the browser cannot record MP4', async () => {
    const { store, start, stop } = setup(undefined, ['video/webm'])
    await start('camera')
    await stop()
    expect(FakeRecorder.made[0].options.mimeType).toBe('video/webm')
    expect(await store.listClips()).toEqual([`camera ${AT}.webm`])
  })

  it('never writes over an earlier recording from the same minute', async () => {
    const store = new MemoryStore({ name: 'trip', files: { [`camera ${AT}.mp4`]: 'kept' } })
    const { start, stop } = setup(store)
    await start('camera')
    await stop()
    expect(await files(store)).toEqual({ [`camera ${AT} (2).mp4`]: 'end', [`camera ${AT}.mp4`]: 'kept' })
  })

  it('takes no harm from start or stop pressed twice', async () => {
    const { store, onSaved, run, hook } = setup()
    await run(() => Promise.all([hook.result.current.start({ source: 'camera' }), hook.result.current.start({ source: 'camera' })]))
    await run(() => Promise.all([hook.result.current.stop(), hook.result.current.stop()]))
    expect(await store.listClips()).toHaveLength(1)
    expect(FakeRecorder.made).toHaveLength(1)
    expect(onSaved).toHaveBeenCalledOnce()
  })

  it('shows the camera before recording, and holds nothing for the screen', async () => {
    const { media, run, hook, live, state } = setup()
    await run(() => hook.result.current.prepare('camera'))
    expect(state()).toMatchObject({ phase: 'ready' })
    expect(state().preview).not.toBeNull()
    await run(() => hook.result.current.prepare('screen'))
    expect(live()).toEqual([])
    expect(state()).toMatchObject({ phase: 'idle', preview: null })
    expect(media.getDisplayMedia).not.toHaveBeenCalled()
  })

  it('releases the camera when told to, also one that arrives afterwards', async () => {
    const { run, hook, live } = setup()
    await run(() => hook.result.current.prepare('camera'))
    await run(() => hook.result.current.release())
    expect(live()).toEqual([])
    await run(() => {
      const asked = hook.result.current.prepare('camera')
      hook.result.current.release()
      return asked
    })
    expect(live()).toEqual([])
  })

  it('records nothing when stopped while it is still starting', async () => {
    const { store, run, hook, live, state } = setup()
    await run(() => {
      const starting = hook.result.current.start({ source: 'camera' })
      void hook.result.current.stop()
      return starting
    })
    expect(await store.listClips()).toEqual([])
    expect(live()).toEqual([])
    expect(state().phase).toBe('idle')
    expect((await store.createRecording(`camera ${AT}.mp4`)).name).toBe(`camera ${AT}.mp4`)
  })

  it('stops, releases and saves when its component goes away', async () => {
    const { store, start, hook, live } = setup()
    await start('camera')
    hook.unmount()
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(live()).toEqual([])
    expect(await store.listClips()).toHaveLength(1)
  })

  it('ends normally when the browser stops the screen sharing', async () => {
    const { store, media, onSaved, start, run, state } = setup()
    await start('both')
    await run(() => media.tracks.find((track) => track.label === 'screen')!.end())
    expect(state()).toMatchObject({ phase: 'idle', problem: null })
    expect(await store.listClips()).toHaveLength(2)
    expect(onSaved).toHaveBeenCalledWith(expect.anything(), false)
  })

  it.each([
    ['NotAllowedError', /camera and microphone.*not allowed/i],
    ['NotFoundError', /found no camera and microphone/i],
    ['NotReadableError', /another program/i],
  ])('explains a %s for the camera, and makes no file', async (name, words) => {
    const { store, media, start, state } = setup()
    media.getUserMedia.mockRejectedValue(new DOMException('no', name))
    await start('camera')
    expect(state().problem).toMatch(words)
    expect(state().phase).toBe('idle')
    expect(await store.listClips()).toEqual([])
  })

  it('explains a screen that was not shared, and lets the camera go', async () => {
    const { media, start, live, state } = setup()
    media.getDisplayMedia.mockRejectedValue(new DOMException('cancelled', 'NotAllowedError'))
    await start('both')
    expect(state().problem).toMatch(/no screen was shared/i)
    expect(live()).toEqual([])
    expect(FakeRecorder.made).toEqual([])
  })

  it('stops both when one recorder fails, keeps what there is, and says why', async () => {
    const { store, onSaved, start, give, run, live, state } = setup()
    await start('both')
    await give('one ')
    await run(() => FakeRecorder.made[1].fail('the encoder gave up'))
    expect(state().problem).toMatch(/the encoder gave up/)
    expect(FakeRecorder.made.map((each) => each.state)).toEqual(['inactive', 'inactive'])
    expect(live()).toEqual([])
    expect(await store.listClips()).toHaveLength(2)
    expect(onSaved).toHaveBeenCalledWith(expect.anything(), true)
  })

  it('stops when a file cannot be written, and keeps what was written before without a hole in it', async () => {
    const store = failing('camera', 'write')
    const { onSaved, start, give, state } = setup(store)
    await start('both')
    await give('one ', 'two ', 'three ')
    expect(state()).toMatchObject({ phase: 'idle', problem: expect.stringMatching(/camera .* could not be written.*disk is full/i) })
    expect((await files(store))[`camera ${AT}.mp4`]).toBe('one ')
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ camera: `camera ${AT}.mp4` }), true)
  })

  it('takes away a file that cannot be saved at all, and keeps the other', async () => {
    const store = failing('camera', 'write and close')
    const { onSaved, start, give, state } = setup(store)
    await start('both')
    await give('one ', 'two ')
    expect(state().problem).toMatch(/camera .* could not be/i)
    expect(await store.listClips()).toEqual([`screen ${AT}.mp4`])
    expect(onSaved).toHaveBeenCalledWith({ screen: `screen ${AT}.mp4` }, true)
    expect((await store.createRecording(`camera ${AT}.mp4`)).name).toBe(`camera ${AT}.mp4`)
  })

  it('makes neither file when the second cannot be made', async () => {
    const store = new MemoryStore({ name: 'trip', files: {} })
    const create = store.createRecording.bind(store)
    store.createRecording = async (name) => {
      if (name.startsWith('camera')) throw new DOMException('Access was taken away', 'NotAllowedError')
      return create(name)
    }
    const { start, live, state } = setup(store)
    await start('both')
    expect(state()).toMatchObject({ phase: 'idle', problem: expect.stringMatching(/could not be started.*taken away/i) })
    expect(live()).toEqual([])
    expect((await create(`screen ${AT}.mp4`)).name).toBe(`screen ${AT}.mp4`)
  })

  it('leaves no file when nothing was recorded', async () => {
    const { store, onSaved, start, stop, state } = setup()
    await start('camera')
    FakeRecorder.made[0].last = ''
    await stop()
    expect(await store.listClips()).toEqual([])
    expect(state().problem).toMatch(/nothing was recorded/i)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('holds the folder open while it records', async () => {
    const { start, stop } = setup()
    await start('camera')
    expect(switchBlockers.size).toBe(1)
    await stop()
    expect(switchBlockers.size).toBe(0)
  })
})
