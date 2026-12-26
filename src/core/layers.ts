/**
 * Where titles and B-roll land in the edit, for the preview and the script. A copy of place, in_turn, wrap and the
 * corner picture's place in assets/script/layers.py and render.py: change them together.
 */
import { wrap } from './captions'
import { clipName, nameOf } from './clipName'
import { cutSeconds, locate, printable } from './playback'
import type { ScriptWord } from './script'
import type { AngleLayer, Cut, Layer, LayerBase, MediaLayer, ReelSettings, TitleLayer } from './types'

/** Characters in a title, and in its second line: MAX_TEXT in layers.py. */
export const TITLE_CHARS = 100
/** The most layers a project holds; layers.py refuses more. */
export const MAX_LAYERS = 500
/** MIN_SECONDS in layers.py: less than this left of a layer at the edge of a cut is not shown. */
const MIN_SECONDS = 0.1
/** How many characters a line of each style holds: the title's, then the second line's (LOOKS in layers.py). */
const LINE_CHARS = { headline: [20, 32], 'lower-third': [26, 36] } as const
/** A word this much later than the one before is another part of the footage, not the same moment. */
const SAME_MOMENT_SECONDS = 10

export const isTitle = (layer: Layer): layer is TitleLayer => layer.kind === 'title'
export const isMedia = (layer: Layer): layer is MediaLayer => layer.kind === 'media'
export const isAngle = (layer: Layer): layer is AngleLayer => layer.kind === 'angle'

/** PICTURE_SUFFIXES in media.py: the still pictures that can be B-roll. */
export const PICTURE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp']
export const isPicture = (name: string) => PICTURE_EXTENSIONS.some((end) => name.toLowerCase().endsWith(end))

/** The B-roll files the layers show. */
export const mediaNames = (layers: Layer[]) => layers.filter(isMedia).map((layer) => nameOf(layer.media))

/** A stretch of a clip in the edit, in frames at the reel's frame rate. */
export interface PlacedShot {
  file: string
  start: number
  frames: number
}

/** A layer on the reel: from which frame, and for how many. */
export interface Placed<L> {
  layer: L
  start: number
  frames: number
}

/** As round_half_up in render.py. */
const roundHalfUp = (x: number) => Math.floor(x + 0.5 + 1e-6)

/** The cuts as the frames render.py gives them. */
export function shotsOf(cuts: Cut[], durations: Record<string, number>, fps: number): PlacedShot[] {
  return cuts.map((cut) => {
    const start = roundHalfUp(cut.start * fps)
    const end = cut.start + (cutSeconds(cut, durations) ?? 1e6)
    return { file: cut.file, start, frames: Math.max(1, roundHalfUp(end * fps) - start) }
  })
}

/** The frame of the reel shown at a time of the edit; null outside it. */
export function frameAt(cuts: Cut[], durations: Record<string, number>, shots: PlacedShot[], fps: number, at: number): number | null {
  const spot = locate(cuts, durations, at)
  if (!spot) return null
  let offset = 0
  for (let i = 0; i < spot.cutIndex; i++) offset += shots[i].frames
  const shot = shots[spot.cutIndex]
  return offset + Math.min(shot.frames - 1, Math.max(0, Math.floor(spot.time * fps + 1e-3) - shot.start))
}

/**
 * Where each layer shows. A moment with a word or a pause taken out of it is still one stretch of the reel; footage
 * that is there twice gives two.
 */
export function place<L extends LayerBase>(layers: L[], shots: PlacedShot[], fps: number): Placed<L>[] {
  const names = shots.map((shot) => nameOf(shot.file))
  return layers.flatMap((layer) => {
    const name = nameOf(layer.file)
    const first = roundHalfUp(layer.start * fps)
    const last = Math.max(first + 1, roundHalfUp(layer.end * fps))
    /** First reel frame, the one after, and the clip frame reached. */
    const stretches: [number, number, number][] = []
    let at = 0
    shots.forEach((shot, i) => {
      const begin = Math.max(first, shot.start)
      const end = Math.min(last, shot.start + shot.frames)
      if (begin < end && names[i] === name) {
        const reel = at + begin - shot.start
        const before = stretches.at(-1)
        if (before && before[1] === reel && before[2] <= begin) {
          before[1] = reel + end - begin
          before[2] = end
        } else stretches.push([reel, reel + end - begin, end])
      }
      at += shot.frames
    })
    const enough = Math.min(roundHalfUp(MIN_SECONDS * fps), last - first)
    return stretches.filter(([start, stop]) => stop - start >= enough).map(([start, stop]) => ({ layer, start, frames: stop - start }))
  })
}

/** The one of those sharing a place shown at a frame: the latest to start, the last in the file among equals. */
function topAt<L>(placed: Placed<L>[], frame: number): Placed<L> | undefined {
  let top: Placed<L> | undefined
  for (const each of placed) {
    if (each.start <= frame && frame < each.start + each.frames && (!top || each.start >= top.start)) top = each
  }
  return top
}

/** [first frame, frames, title] for titles of one style, so never two at once. As in_turn in layers.py. */
export function inTurn(placed: Placed<TitleLayer>[]): [number, number, Placed<TitleLayer>][] {
  const edges = [...new Set(placed.flatMap((p) => [p.start, p.start + p.frames]))].sort((a, b) => a - b)
  const out: [number, number, Placed<TitleLayer>][] = []
  edges.slice(0, -1).forEach((start, i) => {
    const top = topAt(placed, start)
    if (!top) return
    const before = out.at(-1)
    if (before && before[2] === top && before[0] + before[1] === start) before[1] = edges[i + 1] - before[0]
    else out.push([start, edges[i + 1] - start, top])
  })
  return out
}

/** The titles on screen at a frame: at most one of each style. */
export function onScreen(placed: Placed<TitleLayer>[], frame: number): Placed<TitleLayer>[] {
  return (['headline', 'lower-third'] as const).flatMap((style) => topAt(placed.filter((p) => p.layer.style === style), frame) ?? [])
}

/** The B-roll on screen at a frame, lowest first: at most one full and one in the corner. */
export function brollAt(placed: Placed<MediaLayer>[], frame: number): Placed<MediaLayer>[] {
  return (['full', 'corner'] as const).flatMap((placement) => topAt(placed.filter((p) => p.layer.placement === placement), frame) ?? [])
}

/** Python's round(): halves go to the even number. */
const roundEven = (x: number) => {
  const up = Math.round(x)
  return up - x === 0.5 && up % 2 !== 0 ? up - 1 : up
}

export interface Size {
  width: number
  height: number
}

/** The render's size in pixels, as output_format in render.py. */
export function frameSize(aspect: ReelSettings['aspect'], resolution: number): Size {
  const [across, down] = aspect.split(':').map(Number)
  const scale = resolution / Math.min(across, down)
  return { width: roundEven((across * scale) / 2) * 2, height: roundEven((down * scale) / 2) * 2 }
}

/** A stretch of text a corner picture keeps off, as [top, bottom, right]: it starts at the left of the frame. */
export type Strip = [number, number, number]

/**
 * The width of the widest line of the lower thirds, in the reel's pixels, or null when there is none. `measure` gives
 * a line's width in the bold font at a size. As layers._measured does.
 */
export function widestLowerThird(layers: TitleLayer[], frame: Size, measure: (text: string, size: number) => number): number | null {
  const short = Math.min(frame.width, frame.height)
  const widths = layers
    .filter((layer) => layer.style === 'lower-third')
    .flatMap(titleLines)
    .map(({ text, level }) => measure(text, roundEven(short * [0.052, 0.036][level])))
  return widths.length ? Math.max(...widths) : null
}

/**
 * The text that is drawn low enough for a corner picture to meet it: the captions, as wide as they can be, and the
 * lower third when the reel has one, `lowerThird` being the width of its widest line. As layers.keep_off.
 */
export function keepOff(frame: Size, captionsAt: ReelSettings['captionPosition'] | null, lowerThird: number | null): Strip[] {
  const short = Math.min(frame.width, frame.height)
  const [topEdge, bottomEdge] = frame.height > frame.width ? [0.12, 0.2] : [0.08, 0.08]
  const captionHeight = roundEven(Math.max(24, short * 0.062) * 1.6) * 2
  const captionY = (position: ReelSettings['captionPosition']) =>
    roundEven({ top: frame.height * topEdge, middle: (frame.height - captionHeight) / 2, bottom: frame.height * (1 - bottomEdge) - captionHeight }[position] / 2) * 2
  const margin = roundEven((frame.width * 0.05) / 2) * 2
  const right = frame.width - margin
  const strips: Strip[] = []
  if (captionsAt) strips.push([captionY(captionsAt), captionY(captionsAt) + captionHeight, right])
  if (lowerThird !== null) {
    // two lines of each size and the box's padding: _height in layers.py
    const height = [0.052, 0.036].reduce((sum, size) => sum + 2 * roundEven(roundEven(short * size) * 1.25), 0) + 2 * roundEven(short * 0.015)
    const above = captionsAt === 'bottom' ? captionY('bottom') - roundEven(short * 0.01) : frame.height * (1 - bottomEdge)
    const y = Math.floor(Math.trunc(above - height) / 2) * 2
    // the accent bar, the padding either side and the text, which is shrunk when it would be wider than the frame
    const box = roundEven(short * 0.012) + 2 * roundEven(short * 0.025) + roundEven(lowerThird)
    strips.push([y, y + height, Math.min(right, margin + box)])
  }
  return strips
}

/**
 * Where a corner picture of this shape goes: at most 30% of the frame each way, at the bottom right, or as far up from
 * there as it takes to clear the text in `avoid` that reaches that far to the right. corner_box in render.py.
 */
export function cornerBox(frame: Size, width: number, height: number, avoid: Strip[]) {
  const scale = Math.min((frame.width * 0.3) / width, (frame.height * 0.3) / height)
  const [w, h] = [width, height].map((side) => Math.max(2, roundHalfUp((side * scale) / 2) * 2))
  const margin = roundHalfUp(frame.width * 0.04)
  const gap = roundHalfUp(Math.min(frame.width, frame.height) * 0.01)
  let bottom = frame.height - margin
  const even = (x: number) => Math.floor(x / 2) * 2
  const x = even(frame.width - margin - w)
  for (const [top, end, right] of [...avoid].sort((a, b) => b[0] - a[0])) {
    if (right + gap > x && bottom > top && bottom - h < end) bottom = top - gap
  }
  return { x, y: even(Math.max(margin, bottom - h)), width: w, height: h }
}

/** At most two lines of about `chars`, longer when the text needs it, rather than one very long one. */
export function wrapTitle(text: string, chars: number): string[] {
  const words = text.split(' ')
  return wrap(words, Math.max(chars, Math.ceil([...text].length / 2))).map((line) => line.join(' '))
}

/** The lines of a title; level 0 is the title, 1 the second line. */
export function titleLines(layer: TitleLayer): { text: string; level: 0 | 1 }[] {
  return ([0, 1] as const).flatMap((level) => {
    const text = printable((level === 0 ? layer.text : layer.subtitle) ?? '')
    return text ? wrapTitle(text, LINE_CHARS[layer.style][level]).map((line) => ({ text: line, level })) : []
  })
}

/** The footage a layer goes on. */
export interface Moment {
  file: string
  start: number
  end: number
  /** How many of the chosen words it covers. */
  words: number
}

/**
 * The moment of a clip that chosen words are: from the first, as far as they stay in one part of one clip. A layer
 * sits on one stretch of footage, so words moved in from elsewhere are left to another one.
 */
export function momentOf(chosen: ScriptWord[]): Moment | null {
  const first = chosen[0]
  const file = first && clipName(first.file)
  if (!file) return null
  let { start, end } = first.word
  let words = 1
  for (const { word, file: other } of chosen.slice(1)) {
    if (clipName(other) !== file || word.start < start || word.start - end > SAME_MOMENT_SECONDS) break
    end = Math.max(end, word.end)
    words++
  }
  start = Math.max(0, start)
  return { file, start, end: Math.max(end, start + 0.01), words }
}

/**
 * The layers to show a chip for before each word of the script, by the word's place: at the first word of each
 * stretch of the script that the layer is on.
 */
export function chipsFor<L extends LayerBase>(layers: L[], words: ScriptWord[]): Map<number, L[]> {
  const chips = new Map<number, L[]>()
  if (layers.length === 0) return chips
  const names = words.map((w) => nameOf(w.file))
  for (const layer of layers) {
    const name = nameOf(layer.file)
    /** The last word it was on, by its place. */
    let last = -2
    words.forEach(({ word }, i) => {
      const middle = (word.start + word.end) / 2
      if (names[i] !== name || middle < layer.start || middle >= layer.end) return
      if (last !== i - 1 || word.start < words[last].word.start) chips.set(i, [...(chips.get(i) ?? []), layer])
      last = i
    })
  }
  return chips
}
