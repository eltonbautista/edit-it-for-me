import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Layer, MediaLayer, ReelSettings, TitleLayer, Transcript } from '../core/types'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { EditPreview } from './EditPreview'

const transcript: Transcript = {
  version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [],
  words: ['We', 'slip', 'into', 'the', 'dark', 'tunnel.'].map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25, speaker: null })),
}

function show(settings: Partial<ReelSettings> = {}, cuts = 'a.mp4 0 4\n', skipped: string[] = [], layers: Layer[] = [], store: MemoryStore | null = null, playing = false) {
  const listeners = new Set<(at: number) => void>()
  let now = 0
  const player: CutPlayerApi = {
    videoRef: () => {}, playing, skipped, toggle: vi.fn(), seek: vi.fn(), playAround: vi.fn(), playTake: vi.fn(),
    onTick: (listener) => {
      listeners.add(listener)
      listener(now)
      return () => void listeners.delete(listener)
    },
  }
  const state = loadedState(cuts, { transcripts: { 'a.mp4': transcript }, settings: { ...DEFAULT_SETTINGS, ...settings }, layers })
  const result = renderWithProject(
    <>
      <textarea aria-label="Plan" />
      <button type="button">Other</button>
      <input type="checkbox" aria-label="Tick" />
      <EditPreview player={player} />
    </>,
    state,
    store,
  )
  return { ...result, player, tick: (at: number) => act(() => {
    now = at
    listeners.forEach((listener) => listener(at))
  }) }
}
const caption = (container: HTMLElement) => container.querySelector('.caption')
const lines = (container: HTMLElement) => [...container.querySelectorAll('.caption__text > div')].map((line) => line.textContent)

describe('EditPreview', () => {
  it('plays and pauses with Space, without scrolling', async () => {
    const { player } = show()
    expect(fireEvent.keyDown(document.body, { key: ' ' })).toBe(false) // false: the default was prevented
    expect(player.toggle).toHaveBeenCalledTimes(1)
  })

  it('leaves Space to a focused button or tab, which it presses', async () => {
    const { player } = show()
    const button = screen.getByRole('button', { name: 'Other' })
    const click = vi.fn()
    button.addEventListener('click', click)
    button.focus()
    await userEvent.keyboard(' ')
    expect(click).toHaveBeenCalledTimes(1)
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('leaves Space to text fields and checkboxes', async () => {
    const { player } = show()
    await userEvent.type(screen.getByRole('textbox', { name: 'Plan' }), 'a b')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick' }))
    await userEvent.keyboard(' ')
    expect(screen.getByRole('textbox', { name: 'Plan' })).toHaveValue('a b')
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('leaves Space to the buttons while there is nothing to play', () => {
    const { player } = show({}, '')
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Other' }), { key: ' ' })).toBe(true)
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('names only skipped clips that are still in the edit', () => {
    show({}, 'a.mp4 0 4\n', ['gone.mp4', 'a.mp4'])
    expect(screen.getByRole('status')).toHaveTextContent(/: a\.mp4$/)
  })

  it('says so when the render will be shorter than the preview', () => {
    const note = () => screen.queryByText(/the render/i)?.textContent
    const { unmount } = show()
    expect(note()).toBeUndefined()
    unmount()
    const pauses = show({ removeSilence: true, maxLength: 60 })
    expect(note()).toBe('Remove pauses is on, so the render will be shorter than this preview.')
    pauses.unmount()
    show({ maxLength: 60 })
    expect(note()).toBe('The render stops at the 60 s length cap, so it will be shorter than a longer preview.')
  })

  it('shows the caption for the moment, and none when captions are off', () => {
    const { container, tick } = show({ captions: true })
    expect(lines(container)).toEqual(['We slip into', 'the dark tunnel.'])
    tick(3)
    expect(caption(container)).toBeNull()
    expect(caption(show({ captions: false }).container)).toBeNull()
  })

  it('colours the word being said in the highlight style', () => {
    const { container, tick } = show({ captions: true, captionStyle: 'highlight', captionColor: '#00ff00' })
    tick(0.65)
    const lit = [...caption(container)!.querySelectorAll('span[style*="color"]')]
    expect(lit.map((span) => span.textContent!.trim())).toEqual(['into'])
  })

  it('shapes the frame as the reel', () => {
    const { container } = show({ aspect: '16:9' })
    expect(container.querySelector<HTMLElement>('.prev__frame')!.style.aspectRatio).toBe('16 / 9')
  })

  it('has no total to scrub until every clip is measured', () => {
    show({}, 'a.mp4 0 end\n')
    expect(screen.getByRole('slider', { name: 'Position in the edit' })).toBeDisabled()
  })
})

describe('EditPreview: titles', () => {
  const title: TitleLayer = { id: 't', file: 'a.mp4', start: 1, end: 2, kind: 'title', text: 'Maria Lopez', subtitle: 'Head of research at the Institute for Coastal Studies', style: 'lower-third' }
  const titles = (container: HTMLElement) => [...container.querySelectorAll('.title')]

  it('shows a title over its stretch of the edit, wrapped as the render wraps it', () => {
    const { container, tick } = show({}, 'a.mp4 0.5 4\n', [], [title])
    expect(titles(container)).toEqual([])
    tick(0.6)
    expect(titles(container)).toHaveLength(1)
    expect([...container.querySelectorAll('.title__box > div')].map((line) => line.textContent))
      .toEqual(['Maria Lopez', 'Head of research at the', 'Institute for Coastal Studies'])
    expect(titles(container)[0]).toHaveClass('title--lower-third')
    tick(1.6)
    expect(titles(container)).toEqual([])
  })

  it('makes room for the captions where they want the same place', () => {
    const both = [title, { ...title, id: 'h', style: 'headline' as const }]
    const { container, tick } = show({ captions: true, captionPosition: 'top' }, 'a.mp4 0 4\n', [], both)
    tick(1.2)
    expect(container.querySelector('.title--headline')).toHaveClass('title--moved')
    expect(container.querySelector('.title--lower-third')).not.toHaveClass('title--moved')
  })
})

describe('EditPreview: B-roll', () => {
  const broll = (id: string, start: number, end: number, media: string, more: Partial<MediaLayer> = {}): MediaLayer =>
    ({ id, file: 'a.mp4', start, end, kind: 'media', media, from: 0, placement: 'full', ...more })
  const files = { 'b.mp4': 'x', 'c.mp4': 'x', 'd.mp4': 'x', 'logo.png': 'x' }
  const play = vi.fn(async () => {})
  const pause = vi.fn()
  beforeEach(() => {
    play.mockClear()
    pause.mockClear()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play)
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause)
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  const open = (layers: Layer[], settings: Partial<ReelSettings> = {}, playing = false) =>
    show({ captions: false, ...settings }, 'a.mp4 0 9\n', [], layers, new MemoryStore({ name: 'trip', files }), playing)
  const items = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.broll')]
  const shown = (container: HTMLElement) => items(container).filter((el) => el.style.visibility !== 'hidden').map((el) => el.dataset.media)

  it('shows it for its moment only, muted and from where it is told to, loading the next one ahead', async () => {
    const { container, tick } = open([broll('1', 1, 3, 'b.mp4', { from: 2 }), broll('2', 5, 6, 'c.mp4'), broll('3', 7, 8, 'd.mp4')])
    await waitFor(() => expect(items(container)[0]).toHaveAttribute('src'))
    expect(items(container).map((el) => el.dataset.media)).toEqual(['b.mp4'])
    expect(shown(container)).toEqual([])
    expect((items(container)[0] as HTMLVideoElement).currentTime).toBe(2)
    tick(2)
    expect(shown(container)).toEqual(['b.mp4'])
    const video = items(container)[0] as HTMLVideoElement
    expect(video.muted).toBe(true)
    await waitFor(() => expect(video.currentTime).toBe(3))
    expect(items(container).map((el) => el.dataset.media)).toEqual(['b.mp4', 'c.mp4'])
    tick(4)
    expect(shown(container)).toEqual([])
    expect(items(container).map((el) => el.dataset.media)).toEqual(['c.mp4'])
    expect(play).not.toHaveBeenCalled()
  })

  it('plays with the edit', async () => {
    const { container, tick } = open([broll('1', 0, 3, 'b.mp4')], {}, true)
    await waitFor(() => expect(items(container)[0]).toHaveAttribute('src'))
    tick(1)
    expect(play).toHaveBeenCalled()
  })

  it('keeps no more than two videos open', async () => {
    const layers = [broll('1', 0, 3, 'b.mp4'), broll('2', 0, 3, 'c.mp4', { placement: 'corner' }), broll('3', 4, 5, 'd.mp4')]
    const { container, tick } = open(layers)
    tick(1)
    await waitFor(() => expect(items(container)).toHaveLength(2))
    await new Promise((resolve) => setTimeout(resolve, 20)) // no third one is on its way
    expect(items(container).map((el) => el.dataset.media)).toEqual(['b.mp4', 'c.mp4'])
  })

  it('puts a corner picture where the render does', async () => {
    const { container, tick } = open([broll('1', 0, 3, 'logo.png', { placement: 'corner' })], { aspect: '16:9', resolution: 720 })
    tick(1)
    await waitFor(() => expect(items(container)).toHaveLength(1))
    const picture = items(container)[0] as HTMLImageElement
    expect(picture.tagName).toBe('IMG')
    expect(picture.style.visibility).toBe('hidden') // until its shape is known
    Object.defineProperties(picture, { naturalWidth: { value: 640 }, naturalHeight: { value: 360 } })
    fireEvent.load(picture)
    expect(picture.style.visibility).not.toBe('hidden')
    const { left, top, width, height } = picture.style
    const wanted = [(844 / 1280) * 100, (452 / 720) * 100, 30, 30]
    for (const [i, share] of [left, top, width, height].entries()) expect(parseFloat(share)).toBeCloseTo(wanted[i], 2)
  })

  it.each([['a long one', 'Head of research at the Institute for Coastal Studies', 260], ['a short one', 'Bo', 452]])(
    'keeps a corner picture above %s only when it reaches that far', async (_, text, y) => {
      const pen = { font: '', measureText: (line: string) => ({ width: line.length * 40 }) }
      const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(pen as unknown as CanvasRenderingContext2D)
      const third: TitleLayer = { id: 't', file: 'a.mp4', start: 1, end: 2, kind: 'title', text, subtitle: null, style: 'lower-third' }
      const { container, tick } = open([broll('1', 0, 3, 'logo.png', { placement: 'corner' }), third],
        { aspect: '16:9', resolution: 720, captions: true, captionPosition: 'top' })
      tick(1)
      await waitFor(() => expect(items(container)).toHaveLength(1))
      const picture = items(container)[0] as HTMLImageElement
      Object.defineProperties(picture, { naturalWidth: { value: 640 }, naturalHeight: { value: 360 } })
      fireEvent.load(picture)
      expect(parseFloat(picture.style.top)).toBeCloseTo((y / 720) * 100, 2)
      canvas.mockRestore()
    })

  it('says which can not be played or is not there, and leaves the edit playing', async () => {
    const { container, tick, player } = open([broll('1', 0, 3, 'b.mp4'), broll('2', 0, 3, 'gone.png', { placement: 'corner' })])
    tick(1)
    await waitFor(() => expect(items(container).map((el) => el.dataset.media)).toContain('b.mp4'))
    fireEvent.error(container.querySelector('.broll[data-media="b.mp4"]')!)
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/can't be shown here: .*gone\.png/))
    expect(screen.getByRole('status')).toHaveTextContent('b.mp4')
    expect(items(container)).toEqual([])
    expect(player.toggle).not.toHaveBeenCalled()
  })
})
