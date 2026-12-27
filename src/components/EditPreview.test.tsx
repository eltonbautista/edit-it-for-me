import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Card, Layer, MediaLayer, ReelSettings, TitleLayer, Transcript } from '../core/types'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { EditPreview } from './EditPreview'

const transcript: Transcript = {
  version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [],
  words: ['We', 'slip', 'into', 'the', 'dark', 'tunnel.'].map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25, speaker: null })),
}

function show(
  settings: Partial<ReelSettings> = {}, cuts = 'a.mp4 0 4\n', skipped: string[] = [], layers: Layer[] = [], store: MemoryStore | null = null, playing = false,
  media: string[] = [],
) {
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
  const state = loadedState(cuts, { transcripts: { 'a.mp4': transcript }, settings: { ...DEFAULT_SETTINGS, ...settings }, layers, media })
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

  it('shows a few words at a time, without the stop they end with, when captions are short', () => {
    const { container, tick } = show({ captions: true, captionLength: 'short' })
    expect(lines(container)).toEqual(['We slip into the'])
    expect(caption(container)).toHaveClass('caption--short')
    tick(1.3)
    expect(lines(container)).toEqual(['dark tunnel'])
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

describe('EditPreview: the opening title', () => {
  const opening = (container: HTMLElement) => [...container.querySelectorAll('.title--hook .title__box > div')].map((line) => line.textContent)

  it('is the first thing said, for the first four seconds', () => {
    const { container, tick } = show({ hook: '' }, 'a.mp4 0 9\n')
    expect(opening(container)).toEqual(['We slip into', 'the dark tunnel'])
    tick(3.9)
    expect(opening(container)).not.toEqual([])
    tick(4)
    expect(opening(container)).toEqual([])
  })

  it('is what was written for it, or none', () => {
    expect(opening(show({ hook: ' My  day ' }).container)).toEqual(['My day'])
    expect(opening(show({ hook: null }).container)).toEqual([])
  })

  it('is under captions at the top, which are lower when they are short', () => {
    const { container } = show({ hook: 'My day', captions: true, captionPosition: 'top', captionLength: 'short' })
    expect(container.querySelector('.title--hook')).toHaveClass('title--moved', 'title--by-short')
    const full = show({ hook: 'My day', captions: true, captionPosition: 'bottom' }).container
    expect(full.querySelector('.title--hook')).not.toHaveClass('title--moved')
  })

  it('gives way to a headline that starts later, and comes back', () => {
    const headline: TitleLayer = { id: 'h', file: 'a.mp4', start: 1, end: 2, kind: 'title', text: 'Part one', subtitle: null, style: 'headline' }
    const { container, tick } = show({ hook: 'My day' }, 'a.mp4 0 9\n', [], [headline])
    tick(1.5)
    expect(opening(container)).toEqual([])
    expect(container.querySelector('.title--headline')).toHaveTextContent('Part one')
    tick(2.5)
    expect(opening(container)).toEqual(['My day'])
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

  const open = (layers: Layer[], settings: Partial<ReelSettings> = {}, playing = false, media: string[] = []) =>
    show({ captions: false, ...settings }, 'a.mp4 0 9\n', [], layers, new MemoryStore({ name: 'trip', files }), playing, media)
  /** As the browser says how large a picture is. */
  const load = (picture: Element, width: number, height: number) => {
    Object.defineProperties(picture, { naturalWidth: { value: width }, naturalHeight: { value: height } })
    fireEvent.load(picture)
  }
  const boxOf = (element: HTMLElement) => ['left', 'top', 'width', 'height'].map((side) => parseFloat(element.style.getPropertyValue(side)))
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

  it('puts a popup where the render does, off the captions and the title at the top', async () => {
    const { container, tick } = open([broll('1', 0, 9, 'logo.png', { placement: 'popup' })], { hook: 'My day' })
    tick(5)
    await waitFor(() => expect(items(container)).toHaveLength(1))
    const [picture] = items(container)
    expect(picture.style.visibility).toBe('hidden') // until its shape is known
    load(picture, 1920, 1080)
    expect(picture.style.visibility).not.toBe('hidden')
    expect(picture).toHaveClass('broll--popup', 'broll--boxed')
    // under the title for as long as it is up, for the two are on at the same time at first
    const [left, top, width, height] = boxOf(picture)
    expect(left).toBeGreaterThan(8)
    expect(top).toBeGreaterThan(18)
    expect([left + width / 2, (width * 1080) / (height * 1920)]).toEqual([expect.closeTo(50, 0), expect.closeTo(16 / 9, 1)])
  })

  it('puts one behind whoever talks, who stands at its spot', async () => {
    const { container, tick } = open([broll('1', 1, 3, 'logo.png', { placement: 'behind', spot: 'left' })])
    const behind = () => container.querySelector<HTMLElement>('.prev__frame > .broll--behind[data-on]')
    expect(screen.queryByText(/cut out of the footage/)).toBeInTheDocument()
    tick(0)
    await waitFor(() => expect(items(container)).toHaveLength(1))
    expect(behind()).toBeNull() // loaded ahead
    tick(2)
    expect(behind()).toBeNull() // of no known shape yet: whoever talks stays as large as they are
    load(items(container)[0], 1080, 1920)
    expect(behind()).toHaveAttribute('data-spot', 'left')
    expect(behind()).not.toHaveClass('broll--boxed')
    tick(5)
    expect(behind()).toBeNull()
  })

  it('is a card over a blurred copy of itself behind them, when it has another shape', async () => {
    const { container, tick } = open([broll('1', 0, 3, 'logo.png', { placement: 'behind' })])
    tick(1)
    await waitFor(() => expect(items(container)).toHaveLength(1))
    load(items(container)[0], 1920, 1080)
    const [ground, card] = items(container)
    expect(ground).toHaveClass('broll--ground')
    expect(ground).toHaveAttribute('src', card.getAttribute('src'))
    expect(card).toHaveClass('broll--boxed')
    const wanted = [(66 / 1080) * 100, (214 / 1920) * 100, (950 / 1080) * 100, (534 / 1920) * 100]
    boxOf(card).forEach((share, i) => expect(share).toBeCloseTo(wanted[i], 2))
  })

  it('leaves out what came up by itself while that is off, and what the opening title covers', async () => {
    const auto = [broll('1', 1, 3, 'logo.png', { placement: 'popup', auto: true }), broll('2', 5, 7, 'logo.png', { placement: 'popup', auto: true })]
    const off = open(auto)
    off.tick(6)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(items(off.container)).toEqual([])
    off.unmount()
    const { container, tick } = open(auto, { popups: 'above', hook: 'My day' })
    tick(2)
    await waitFor(() => expect(items(container)).toHaveLength(1)) // the next one, loaded ahead
    load(items(container)[0], 1080, 1080)
    expect(shown(container)).toEqual([])
    tick(6)
    expect(shown(container)).toEqual(['logo.png'])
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

describe('EditPreview: graphics', () => {
  const files = { 'graphics/card-1.png': 'x' }
  const graphic = (card: Card, more: Partial<MediaLayer> = {}): MediaLayer =>
    ({ id: 'g', file: 'a.mp4', start: 0, end: 3, kind: 'media', media: 'graphics/card-1.png', from: 0, placement: 'popup', card, ...more })
  const list: Card = { look: 'list', lines: ['Three tools', 'Figma', ''] }
  const open = (layer: MediaLayer, settings: Partial<ReelSettings> = {}, media: string[] = []) =>
    show(settings, 'a.mp4 0 9\n', [], [layer], new MemoryStore({ name: 'trip', files }), false, media)
  const sketch = (container: HTMLElement) => container.querySelector<HTMLElement>('.sketch')

  it('is the drawing the render made of it', async () => {
    const { container } = open(graphic(list), {}, ['graphics/card-1.png'])
    await waitFor(() => expect(container.querySelector('img.broll--popup')).toHaveAttribute('src'))
    expect(sketch(container)).toBeNull()
    expect(screen.queryByText(/sketch/)).toBeNull()
  })

  it('is a sketch with its words until the render draws it, and nothing is said to be missing', () => {
    const { container, tick } = open(graphic(list))
    expect([...sketch(container)!.querySelectorAll('.sketch__line')].map((line) => line.textContent)).toEqual(['Three tools', 'Figma', ''])
    expect(sketch(container)).toHaveClass('broll--popup', 'broll--boxed', 'sketch--list')
    expect(parseFloat(sketch(container)!.style.left)).toBeCloseTo(8, 0)
    expect(screen.getByText(/sketch.*until the next render/)).toBeInTheDocument()
    expect(screen.queryByRole('status')).toBeNull()
    tick(4)
    expect(sketch(container)).toBeNull()
  })

  it('can be read in a sketch whatever the highlight colour is', () => {
    const { container } = open(graphic({ look: 'words', lines: ['Consistency', 'beats talent'] }), { captionColor: '#000080' })
    const { style } = sketch(container)!
    expect(['--accent', '--on-accent', '--bright'].map((name) => style.getPropertyValue(name))).toEqual(['#000080', '#FFFFFF', '#FFFFFF'])
  })

  it('behind whoever talks fills the frame', () => {
    const { container } = open(graphic({ look: 'number', lines: ['3 000', 'users'] }, { placement: 'behind', spot: 'left' }))
    expect(sketch(container)).toHaveAttribute('data-on')
    expect(sketch(container)).toHaveAttribute('data-spot', 'left')
    expect(sketch(container)).not.toHaveClass('broll--boxed')
  })

  it('is a sketch where its drawing is of another shape, as in a short of a wide video', async () => {
    const { container } = open(graphic(list, { placement: 'behind' }), {}, ['graphics/card-1.png'])
    await waitFor(() => expect(container.querySelector('img.broll--behind')).toHaveAttribute('src'))
    const drawing = container.querySelector('img.broll--behind')!
    Object.defineProperties(drawing, { naturalWidth: { value: 1920 }, naturalHeight: { value: 1080 } })
    fireEvent.load(drawing)
    expect(sketch(container)).not.toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })

  it('is a sketch when its drawing will not load', async () => {
    const { container } = open(graphic(list, { media: 'graphics/card-2.png' }), {}, ['graphics/card-2.png'])
    await waitFor(() => expect(sketch(container)).not.toBeNull())
    expect(screen.queryByRole('status')).toBeNull()
  })
})
