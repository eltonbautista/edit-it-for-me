import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Cut } from '../core/types'
import type { ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState } from '../test/renderWithProject'
import { useCutPlayer } from './useCutPlayer'

/** As much of a <video> as the player uses. `play` advances nothing: tests move currentTime and call `frame`. */
class FakeVideo extends EventTarget {
  src = ''
  paused = true
  seeking = false
  ended = false
  duration = NaN
  seeks: number[] = []
  private time = 0
  private callback: (() => void) | null = null
  get currentTime() {
    return this.time
  }
  set currentTime(time: number) {
    this.seeks.push(time)
    this.time = time
    this.ended = false
  }
  play() {
    this.paused = false
    return Promise.resolve()
  }
  pause() {
    this.paused = true
  }
  removeAttribute() {
    this.src = ''
  }
  load() {}
  requestVideoFrameCallback(callback: () => void) {
    this.callback = callback
    return 1
  }
  cancelVideoFrameCallback() {
    this.callback = null
  }
  /** Playback reaches `time` between two frames. */
  reach(time: number) {
    this.time = time
  }
  /** Playback reaches `time` and a frame is shown. */
  frame(time: number) {
    this.time = time
    this.callback?.()
  }
}

const cut = (file: string, start: number, end: number | null, id = `${file}${start}`): Cut => ({ id, file, start, end })
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve)))

async function play(cuts: Cut[], overrides: Partial<ProjectState> = {}) {
  const store = new MemoryStore({ name: 'trip', files: { 'a.mp4': 'video', 'b.mp4': 'video' } })
  const state = loadedState(null, { durations: { 'a.mp4': 10, 'b.mp4': 8 }, clips: ['a.mp4', 'b.mp4'], ...overrides })
  const dispatch = vi.fn()
  const api = { state, dispatch, store, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false } }
  const wrapper = ({ children }: { children: ReactNode }) => <ProjectContext.Provider value={api}>{children}</ProjectContext.Provider>
  const hook = renderHook((next: Cut[]) => useCutPlayer(next), { wrapper, initialProps: cuts })
  const video = new FakeVideo()
  act(() => hook.result.current.videoRef(video as unknown as HTMLVideoElement))
  await settle()
  let at = -1
  hook.result.current.onTick((time) => (at = time))
  const run = async (step: () => void) => {
    act(step)
    await settle()
  }
  return {
    video, dispatch, store, run,
    player: () => hook.result.current,
    at: () => at,
    toggle: () => run(() => hook.result.current.toggle()),
    seek: (time: number) => run(() => hook.result.current.seek(time)),
    frame: (time: number) => run(() => video.frame(time)),
    edit: async (next: Cut[]) => {
      hook.rerender(next)
      await settle()
    },
    fire: (type: string) => run(() => video.dispatchEvent(new Event(type))),
  }
}

describe('useCutPlayer', () => {
  const two = [cut('a.mp4', 1, 2), cut('a.mp4', 5, 6)]

  it('shows the first frame of the edit before anything is played', async () => {
    const { video, player } = await play(two)
    expect(video.src).toMatch(/^blob:/)
    expect(video.currentTime).toBe(1)
    expect(player().playing).toBe(false)
  })

  it('jumps to the next cut at the end of one, and stops at the last', async () => {
    const { video, toggle, frame, player, at } = await play(two)
    await toggle()
    await frame(1.5)
    expect(at()).toBeCloseTo(0.5)
    await frame(2)
    expect(video.currentTime).toBe(5)
    expect(player().playing).toBe(true)
    expect(at()).toBe(1)
    await frame(6)
    expect(player().playing).toBe(false)
    expect(video.paused).toBe(true)
    await toggle() // and play starts over
    expect(video.currentTime).toBe(1)
  })

  it('leaves a cut just before its end, without waiting for the frame that lies past it', async () => {
    const { video, toggle } = await play(two)
    await toggle()
    vi.useFakeTimers()
    act(() => video.frame(1.95)) // the last frame wanted
    expect(video.currentTime).toBe(1.95)
    video.reach(1.99)
    act(() => void vi.advanceTimersByTime(40))
    expect(video.currentTime).toBe(5)
    vi.useRealTimers()
  })

  it('does not seek where one cut carries straight on into the next', async () => {
    const { video, toggle, frame, at } = await play([cut('a.mp4', 1, 2), cut('a.mp4', 2, 3)])
    await toggle()
    video.seeks = []
    await frame(2.01)
    await frame(2.5)
    expect(video.seeks).toEqual([])
    expect(at()).toBeCloseTo(1.5)
  })

  it('plays two cuts of the same footage one after the other', async () => {
    const { video, toggle, frame, player, at } = await play([cut('a.mp4', 1, 2, 'x'), cut('a.mp4', 1, 2, 'y')])
    await toggle()
    await frame(2)
    expect(video.currentTime).toBe(1)
    expect(at()).toBe(1)
    await frame(2)
    expect(player().playing).toBe(false)
  })

  it('changes the source when the next cut is in another clip', async () => {
    const { video, toggle, frame } = await play([cut('a.mp4', 1, 2), cut('b.mp4', 3, 4)])
    const first = video.src
    await toggle()
    await frame(2)
    expect(video.src).not.toBe(first)
    expect(video.currentTime).toBe(3)
    expect(video.paused).toBe(false)
  })

  it('seeks to an edit time, playing or not', async () => {
    const { video, seek, player } = await play(two)
    await seek(1.25)
    expect(video.currentTime).toBeCloseTo(5.25)
    expect(player().playing).toBe(false)
  })

  it('skips a clip that is missing, and says so', async () => {
    const { video, toggle, frame, player } = await play([cut('a.mp4', 1, 2), cut('gone.mp4', 0, 1), cut('a.mp4', 5, 6)])
    await toggle()
    await frame(2)
    expect(video.currentTime).toBe(5)
    expect(player().skipped).toEqual(['gone.mp4'])
  })

  it('skips a clip the browser cannot play', async () => {
    const { video, toggle, fire, player, dispatch } = await play([cut('b.mp4', 1, 2), cut('a.mp4', 5, 6)])
    await toggle()
    await fire('error')
    expect(video.currentTime).toBe(5)
    expect(player().skipped).toEqual(['b.mp4'])
    expect(dispatch).toHaveBeenCalledWith({ type: 'previewFailed', file: 'b.mp4' })
  })

  it('asks again for a clip that stops reading after it had loaded, as when it was replaced on disk', async () => {
    const { video, toggle, fire, player, dispatch } = await play([cut('b.mp4', 1, 2), cut('a.mp4', 5, 6)])
    video.duration = 8
    await fire('loadedmetadata')
    const old = video.src
    await toggle()
    await fire('error')
    expect(video.src).not.toBe(old)
    expect(video.currentTime).toBe(1)
    expect(player().playing).toBe(true)
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'previewFailed', file: 'b.mp4' })
    await fire('error') // and if the new one won't read either, it can't be played
    expect(player().skipped).toEqual(['b.mp4'])
    expect(video.currentTime).toBe(5)
  })

  /** Loads, then fails where the damage is: every time, as a damaged file does. */
  const damaged = async ({ video, fire }: Awaited<ReturnType<typeof play>>) => {
    video.duration = 8
    await fire('loadedmetadata')
    await fire('error')
  }

  it('asks once more for a damaged clip that loads and then fails, then skips it and plays the next cut', async () => {
    const played = await play([cut('b.mp4', 1, 2), cut('a.mp4', 5, 6)])
    const { video, toggle, player, dispatch } = played
    await toggle()
    await damaged(played)
    expect(player().skipped).toEqual([])
    expect(video.currentTime).toBe(1)
    await damaged(played)
    expect(player().skipped).toEqual(['b.mp4'])
    expect(video.currentTime).toBe(5)
    expect(player().playing).toBe(true)
    expect(dispatch).toHaveBeenCalledWith({ type: 'previewFailed', file: 'b.mp4' })
  })

  it('does the same while paused, on seeking into the damage', async () => {
    const played = await play([cut('b.mp4', 1, 2), cut('a.mp4', 5, 6)])
    await played.seek(0.5)
    await damaged(played)
    await damaged(played)
    expect(played.player().skipped).toEqual(['b.mp4'])
    expect(played.video.currentTime).toBe(5)
    expect(played.player().playing).toBe(false)
    expect(played.video.paused).toBe(true)
  })

  it('asks again each time the clip is replaced on disk', async () => {
    const played = await play([cut('b.mp4', 1, 2)])
    const { video, store, player, dispatch } = played
    for (const version of ['second', 'third']) {
      video.duration = 8
      await played.fire('loadedmetadata')
      const old = video.src
      store.externalWrite('b.mp4', version)
      await played.fire('error') // the old URL no longer reads
      expect(video.src).not.toBe(old)
    }
    expect(player().skipped).toEqual([])
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'previewFailed', file: 'b.mp4' })
  })

  it('stops when no cut can be played, and when there are none', async () => {
    const none = await play([cut('gone.mp4', 0, 1)])
    await none.toggle()
    expect(none.player().playing).toBe(false)
    const empty = await play([])
    await empty.toggle()
    expect(empty.player().playing).toBe(false)
    expect(empty.video.src).toBe('')
  })

  it('gets past thousands of cuts it cannot play, looking at each once or twice', async () => {
    const gone = Array.from({ length: 20000 }, (_, i) => cut('gone.mp4', 0, 1, `gone${i}`))
    let looks = 0
    for (const each of gone) Object.defineProperty(each, 'file', { get: () => (looks++, 'gone.mp4') })
    const { video, toggle, player } = await play([...gone, cut('a.mp4', 5, 6)])
    looks = 0
    await toggle()
    expect(video.currentTime).toBe(5)
    expect(player().skipped).toEqual(['gone.mp4'])
    expect(player().playing).toBe(true)
    act(() => player().seek(0))
    expect(looks).toBeLessThan(200000)
  })

  it('plays an open-ended cut of an unmeasured clip to where the video ends, and reports its length', async () => {
    const { video, toggle, frame, fire, dispatch } = await play([cut('a.mp4', 1, null), cut('b.mp4', 3, 4)], { durations: {} })
    await toggle()
    video.duration = 9
    await fire('loadedmetadata')
    expect(dispatch).toHaveBeenCalledWith({ type: 'durationFound', file: 'a.mp4', duration: 9 })
    await frame(8)
    expect(video.currentTime).toBe(8)
    video.ended = true
    await fire('ended')
    expect(video.currentTime).toBe(3)
  })

  it('goes on to the next cut when one starts past the end of its clip', async () => {
    const { video, toggle, fire } = await play([cut('a.mp4', 20, 30), cut('b.mp4', 3, 4)], { durations: {} })
    await toggle()
    video.duration = 10
    await fire('loadedmetadata')
    expect(video.currentTime).toBe(3)
  })

  it('keeps playing from the same footage when the cuts are edited around it', async () => {
    const { video, toggle, frame, edit, player, at } = await play(two)
    await toggle()
    await frame(5 - 3) // into the second cut
    await frame(5.5)
    video.seeks = []
    await edit([cut('a.mp4', 5, 5.2, 'new1'), cut('a.mp4', 5.3, 6, 'new2')]) // the first cut gone, this one split
    expect(player().playing).toBe(true)
    expect(video.seeks).toEqual([])
    expect(at()).toBeCloseTo(0.4)
    await frame(6)
    expect(player().playing).toBe(false)
  })

  it('stops, at the nearest footage, when what was playing is removed', async () => {
    const { video, toggle, frame, edit, player } = await play(two)
    await toggle()
    await frame(1.5)
    await edit([two[1]])
    expect(player().playing).toBe(false)
    expect(video.paused).toBe(true)
    expect(video.currentTime).toBe(5)
    await edit([])
    expect(video.src).toBe('')
  })

  it('stays where it is when the cuts are edited after playing to the end', async () => {
    const { video, toggle, frame, edit, at } = await play(two)
    await toggle()
    await frame(2)
    await frame(5.5)
    await frame(6)
    await edit([cut('a.mp4', 5, 6, two[1].id)])
    expect(video.currentTime).not.toBe(5)
    expect(at()).toBeCloseTo(0.5)
  })

  it('stops showing itself as playing when the browser pauses the video', async () => {
    const { video, toggle, fire, player } = await play(two)
    await toggle()
    video.paused = true
    await fire('pause')
    expect(player().playing).toBe(false)
  })

  it('plays from about a second before a stretch to about a second after it, and stops there', async () => {
    const { video, frame, player } = await play([cut('a.mp4', 0, 8)])
    await act(async () => player().playAround(0, 3, 3.5))
    await settle()
    expect(video.currentTime).toBe(2)
    expect(player().playing).toBe(true)
    await frame(4.4)
    expect(player().playing).toBe(true)
    await frame(4.5)
    expect(player().playing).toBe(false)
    expect(video.paused).toBe(true)
  })

  it('takes the second before and after from the cuts beside, when the stretch is at an edge', async () => {
    const { video, frame, player } = await play([cut('a.mp4', 0, 2), cut('a.mp4', 5, 6), cut('b.mp4', 3, 8)])
    await act(async () => player().playAround(1, 5.2, Infinity))
    await settle()
    expect(video.currentTime).toBeCloseTo(1.2) // 0.8 s from the cut before
    await frame(2)
    expect(video.currentTime).toBe(5)
    await frame(6)
    expect(video.currentTime).toBe(3)
    await frame(3.9)
    expect(player().playing).toBe(true)
    await frame(4)
    expect(player().playing).toBe(false)
  })

  it('plays a take from its start to its end, across its cuts', async () => {
    const { video, frame, player } = await play([cut('a.mp4', 0, 2), cut('a.mp4', 5, 6), cut('a.mp4', 7, 9)])
    await act(async () => player().playTake({ text: '', cutIndex: 0, from: 1.5, lastCutIndex: 2, to: 8 }))
    await settle()
    expect(video.currentTime).toBe(1.5)
    await frame(2)
    await frame(6)
    expect(video.currentTime).toBe(7)
    await frame(7.9)
    expect(player().playing).toBe(true)
    await frame(8)
    expect(player().playing).toBe(false)
  })

  it('stops at the end of a take that ends with its cut, without going into the next', async () => {
    const { video, frame, player } = await play([cut('a.mp4', 0, 2), cut('a.mp4', 5, 6)])
    await act(async () => player().playTake({ text: '', cutIndex: 0, from: 0.5, lastCutIndex: 0, to: 2 }))
    await settle()
    await frame(2)
    expect(player().playing).toBe(false)
    expect(video.currentTime).toBe(2)
  })

  it('plays on as usual once the person presses Play or moves', async () => {
    const { video, frame, player, toggle, seek } = await play([cut('a.mp4', 0, 8)])
    await act(async () => player().playAround(0, 3, 3.5))
    await settle()
    await seek(6)
    await frame(6.5)
    expect(player().playing).toBe(true)
    await toggle() // pause
    await toggle()
    await frame(7)
    expect(player().playing).toBe(true)
    expect(video.paused).toBe(false)
  })

  /** At a clip's end a browser queues timeupdate, pause and ended together, and hidden tabs show no frames. */
  const endOfClip = (video: FakeVideo) => () => {
    video.duration = 10
    video.reach(10)
    video.ended = true
    video.paused = true
    for (const type of ['timeupdate', 'pause', 'ended']) video.dispatchEvent(new Event(type))
  }

  it.each(['a.mp4', 'b.mp4'])('plays each cut once after one that ends at its clip\'s end, the next in %s', async (file) => {
    const { video, toggle, player, at } = await play([cut('a.mp4', 4, null), cut(file, 1, 2.5), cut('a.mp4', 3, 4, 'last')])
    await toggle()
    await act(async () => endOfClip(video)())
    await settle()
    expect(video.currentTime).toBe(1)
    expect(at()).toBe(6)
    expect(player().playing).toBe(true)
    expect(video.paused).toBe(false)
  })

  it('stops after a last cut that ends at its clip\'s end', async () => {
    const { video, toggle, player } = await play([cut('a.mp4', 1, 2), cut('a.mp4', 4, null)])
    await toggle()
    await act(async () => video.frame(2))
    await act(async () => endOfClip(video)())
    await settle()
    expect(player().playing).toBe(false)
    await toggle()
    expect(video.currentTime).toBe(1)
  })
})
