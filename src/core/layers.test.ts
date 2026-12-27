import cases from '../../assets/script/tests/layers_cases.json'
import { beside, brollAt, cornerBox, frameAt, frameSize, keepOff, momentOf, onScreen, place, popupBox, shotsOf, shown, titleLines, widestLowerThird, wrapTitle } from './layers'
import type { CaptionsAt } from './layers'
import type { ScriptWord } from './script'
import type { Cut, MediaLayer, PopupSpot, ReelSettings, TitleLayer } from './types'

/** layers_cases.json is shared with test_layers.py: preview and render must put titles in the same places. */
const title = (id: string, file: string, start: number, end: number, style: TitleLayer['style'] = 'lower-third'): TitleLayer =>
  ({ id, file, start, end, kind: 'title', text: id, subtitle: null, style })
const captionsAt = (position: string | null, short: boolean): CaptionsAt =>
  position ? { position: position as ReelSettings['captionPosition'], length: short ? 'short' : 'full' } : null

describe('place', () => {
  it.each(cases.place)('$name', ({ shots, layers, placed }) => {
    const found = place(
      layers.map(([id, file, start, end]) => title(id as string, file as string, start as number, end as number)),
      shots.map(([file, start, frames]) => ({ file: file as string, start: start as number, frames: frames as number })),
      30,
    )
    expect(found.map((p) => [p.layer.id, p.start, p.frames])).toEqual(placed)
  })
})

describe('which title is on screen', () => {
  const placed = cases.onScreen.placed.map(([id, style, start, frames]) => ({
    layer: title(id as string, 'a.mp4', 0, 1, style as TitleLayer['style']), start: start as number, frames: frames as number,
  }))

  it.each(cases.onScreen.at)('at frame %i', (frame, ids) => {
    expect(onScreen(placed, frame as number).map((p) => p.layer.id)).toEqual(ids)
  })
})

describe('wrapping', () => {
  it.each(cases.wrap)('$text', ({ text, chars, lines }) => {
    expect(wrapTitle(text, chars)).toEqual(lines)
  })

  it('cleans a title as the render does, and leaves out an empty second line', () => {
    const layer = { ...title('x', 'a.mp4', 0, 1), text: ' Mar\u0007ia\n Lopez ', subtitle: '  ' }
    expect(titleLines(layer)).toEqual([{ text: 'Maria Lopez', level: 0 }])
  })
})

describe('the preview\'s frames', () => {
  const cuts: Cut[] = [
    { id: '1', file: 'a.mp4', start: 0.51, end: 2 },
    { id: '2', file: 'b.mp4', start: 1, end: null },
  ]
  const durations = { 'b.mp4': 3 }

  it('are those the render gives each cut', () => {
    expect(shotsOf(cuts, durations, 30)).toEqual([{ file: 'a.mp4', start: 15, frames: 45 }, { file: 'b.mp4', start: 30, frames: 60 }])
  })

  it('counts the frame shown at a time of the edit, cut by cut', () => {
    const shots = shotsOf(cuts, durations, 30)
    expect(frameAt(cuts, durations, shots, 30, 0)).toBe(0)
    expect(frameAt(cuts, durations, shots, 30, 1.49)).toBe(45) // the second cut's first
    expect(frameAt(cuts, durations, shots, 30, 2.49)).toBe(75)
    expect(frameAt(cuts, durations, shots, 30, 99)).toBeNull()
  })
})

describe('what a title sits on, from the words chosen', () => {
  const word = (file: string, start: number, index: number): ScriptWord =>
    ({ key: `c:${index}`, cutIndex: 0, file, index, word: { start, end: start + 0.5, text: `w${index}`, speaker: null } })

  it('runs from the first word to the last', () => {
    expect(momentOf([word('./a.mp4', 1, 0), word('a.mp4', 4, 1)])).toMatchObject({ file: 'a.mp4', start: 1, end: 4.5, words: 2 })
  })

  it.each([
    ['another clip', word('b.mp4', 2, 1)],
    ['earlier footage', word('a.mp4', 0, 1)],
    ['footage far further on', word('a.mp4', 60, 1)],
  ])('stops at %s', (_, next) => {
    expect(momentOf([word('a.mp4', 1, 0), next, word('a.mp4', 90, 2)])).toMatchObject({ start: 1, end: 1.5, words: 1 })
  })

  it('is nothing without words, or for a clip outside the folder', () => {
    expect(momentOf([])).toBeNull()
    expect(momentOf([word('/tmp/a.mp4', 1, 0)])).toBeNull()
  })
})

describe('which B-roll is on screen', () => {
  const placed = cases.inserts.placed.map(([id, placement, from, start, frames]) => ({
    layer: { id, file: 'a.mp4', start: 0, end: 1, kind: 'media', media: `${id}.mp4`, from, placement } as MediaLayer,
    start: start as number,
    frames: frames as number,
  }))

  it('is what the render draws, lowest first, each playing on while another covers it', () => {
    for (let frame = 0; frame < 240; frame++) {
      const found = brollAt(placed, frame).map((p) => [p.layer.id, p.layer.from * 30 + frame - p.start])
      const drawn = cases.inserts.drawn
        .filter(([, start, length]) => (start as number) <= frame && frame < (start as number) + (length as number))
        .map(([id, start, , into]) => [id, (into as number) + frame - (start as number)])
      expect(found, `frame ${frame}`).toEqual(drawn)
    }
  })
})

describe('the widest lower third', () => {
  const title = (style: 'headline' | 'lower-third', text: string, subtitle: string | null = null) =>
    ({ id: text, file: 'a.mp4', start: 0, end: 1, kind: 'title', text, subtitle, style }) as const

  it('is the widest line of any of them, each at its own size, and null without one', () => {
    const frame = frameSize('16:9', 720)
    const measure = (text: string, size: number) => text.length * size
    expect(widestLowerThird([title('lower-third', 'Bo', 'Researcher'), title('headline', 'A very long headline')], frame, measure)).toBe(260)
    expect(widestLowerThird([title('headline', 'Hello')], frame, measure)).toBeNull()
  })
})

describe('where a corner picture goes', () => {
  it.each(cases.corner.cases)('$name', ({ aspect, resolution, media, captions, lowerThird, box }) => {
    const frame = frameSize(aspect as ReelSettings['aspect'], resolution)
    const strips = keepOff(frame, captionsAt(captions, false), lowerThird)
    const { x, y, width, height } = cornerBox(frame, media[0], media[1], strips)
    expect([x, y, width, height]).toEqual(box)
  })
})

describe('where a popup goes', () => {
  const picture = { id: 'p', file: 'a.mp4', start: 0, end: 1, kind: 'media', media: 'b.png', from: 0, placement: 'popup' } as const

  it.each(cases.popup.cases)('$name', (each) => {
    const { aspect, resolution, media, spot, captions, short, titles, box } = each
    const frame = frameSize(aspect as ReelSettings['aspect'], resolution)
    const lowerThird = 'lowerThird' in each ? each.lowerThird : undefined
    const placed = (titles as [string, string, string | null][]).map(([style, text, subtitle]) => ({
      layer: { ...title('t', 'a.mp4', 0, 1, style as TitleLayer['style']), text, subtitle }, start: 0, frames: 60,
    }))
    if (lowerThird) placed.push({ layer: title('third', 'a.mp4', 0, 1), start: 0, frames: 60 })
    placed.push({ layer: { ...title('gone', 'a.mp4', 0, 1, 'headline'), text: 'It is over by then, and is two lines' }, start: 0, frames: 40 })
    const strips = beside({ layer: picture, start: 40, frames: 30 }, placed, frame, captionsAt(captions, short), () => lowerThird ?? 0)
    const { x, y, width, height } = popupBox(frame, media[0], media[1], spot as PopupSpot, strips)
    expect([x, y, width, height]).toEqual(box)
  })
})

describe('the layers that are drawn', () => {
  it('are without those placed automatically while that is off', () => {
    const layers = [title('mine', 'a.mp4', 0, 1), { ...title('auto', 'a.mp4', 0, 1), auto: true }]
    expect(shown(layers, 'off').map((layer) => layer.id)).toEqual(['mine'])
    expect(shown(layers, 'behind')).toBe(layers)
  })
})
