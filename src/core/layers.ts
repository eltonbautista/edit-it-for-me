/**
 * Where titles and B-roll land in the edit, for the preview and the script. A copy of place, in_turn, wrap and opening
 * in assets/script/layers.py, of settled in popups.py, and of where pictures go in places.py: change them together.
 */
import { CAPTIONS, openingText, wrap } from './captions'
import { clipName, nameOf } from './clipName'
import { cutSeconds, locate, printable } from './playback'
import type { TimedWord } from './playback'
import type { ScriptWord } from './script'
import type { AngleLayer, Cut, Layer, LayerBase, MediaLayer, PopupSpot, ReelSettings, SpeakerSpot, TitleLayer } from './types'

/** Characters in a title, and in its second line: MAX_TEXT in layers.py. */
export const TITLE_CHARS = 100
/** The most layers a project holds; layers.py refuses more. */
export const MAX_LAYERS = 500
/** MIN_SECONDS in layers.py: less than this left of a layer at the edge of a cut is not shown. */
const MIN_SECONDS = 0.1
/** For each style how many characters a line holds, the title's and then the second line's, and their sizes as shares of
 *  the frame's short side (LOOKS in layers.py). */
const LINE_CHARS = { headline: [20, 32], 'lower-third': [26, 36], hook: [24, 32] } as const
const LINE_SIZES = { headline: [0.07, 0.04], 'lower-third': [0.052, 0.036], hook: [0.058, 0.04] } as const
/** Above and below a title's text (PAD_Y), and the accent's thickness (RULE). */
const PAD_Y = { headline: 0.008, 'lower-third': 0.015, hook: 0.022 } as const
const RULE = 0.012
/** The styles that share a place on screen, so only one of them shows: TITLE_PLACES in layers.py. */
const TITLE_PLACES: TitleLayer['style'][][] = [['headline', 'hook'], ['lower-third']]
/** Lowest first, as in layers.py. */
export const PLACEMENTS: MediaLayer['placement'][] = ['behind', 'full', 'popup', 'corner']
/** The spots there are for a popup, and for the speaker in front of a picture; the first when a layer names none. */
export const SPOTS: { popup: PopupSpot[]; behind: SpeakerSpot[] } = {
  popup: ['top', 'low', 'left', 'right'],
  behind: ['right', 'left', 'middle', 'large'],
}
/** How long the opening title stays, in seconds: HOOK_SECONDS in layers.py. */
const HOOK_SECONDS = 4
/** LEFT and LEFT_OF_TITLE in popups.py: less than this left by a cut, or by a title, of a graphic that came by itself is
 *  not shown. */
const LEFT = 0.6
const LEFT_OF_TITLE = 1
/** A word this much later than the one before is another part of the footage, not the same moment. */
const SAME_MOMENT_SECONDS = 10

export const isTitle = (layer: Layer): layer is TitleLayer => layer.kind === 'title'
export const isMedia = (layer: Layer): layer is MediaLayer => layer.kind === 'media'
export const isAngle = (layer: Layer): layer is AngleLayer => layer.kind === 'angle'

/** PICTURE_SUFFIXES in media.py: the still pictures that can be B-roll. */
const PICTURE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp']
export const isPicture = (name: string) => PICTURE_EXTENSIONS.some((end) => name.toLowerCase().endsWith(end))

/** The layers to draw: without those placed automatically when that is off. They stay in the file. */
export const shown = (layers: Layer[], popups: ReelSettings['popups']) =>
  popups === 'off' ? layers.filter((layer) => layer.auto !== true) : layers

/** Where a popup goes, or whoever talks in front of the picture; null for B-roll with no such choice. As in layers.py. */
export const spotOf = ({ placement, spot }: MediaLayer): PopupSpot | SpeakerSpot | null =>
  placement === 'popup' || placement === 'behind' ? (spot ?? SPOTS[placement][0]) : null

/** The spot for one more like this: where the nearest on its clip is, as popups.py picked the one that leaves the face free. */
export function usualSpot(layers: Layer[], layer: MediaLayer): PopupSpot | SpeakerSpot | null {
  const away = (other: MediaLayer) => Math.abs(other.start - layer.start)
  const [nearest] = layers
    .filter(isMedia)
    .filter((other) => other.placement === layer.placement && nameOf(other.file) === nameOf(layer.file))
    .sort((a, b) => away(a) - away(b))
  return spotOf(nearest ?? { ...layer, spot: null })
}

/** The B-roll files the layers show. */
export const mediaNames = (layers: Layer[]) => layers.filter(isMedia).map((layer) => nameOf(layer.media))

/** A stretch of a clip in the edit, in frames at the reel's frame rate. */
interface PlacedShot {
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

/**
 * The title over the first seconds of a reel of this many frames: `hook`, or when it is blank the first thing said, and
 * none when it is null. The render puts it lower where it would be over a face (`lowered` in layers.py).
 */
export function opening(hook: string | null, words: TimedWord[], fps: number, frames: number): Placed<TitleLayer>[] {
  const text = hook === null ? '' : printable(hook) || openingText(words)
  if (!text) return []
  const seconds = Math.min(frames, roundHalfUp(HOOK_SECONDS * fps))
  return [{ layer: { id: 'hook', file: '', start: 0, end: HOOK_SECONDS, kind: 'title', text, subtitle: null, style: 'hook' }, start: 0, frames: seconds }]
}

/**
 * What is on this version of the reel, without the graphics that came by themselves where a title at the top is, or
 * where a cut leaves only a blink of one.
 */
export function settled<L extends TitleLayer | MediaLayer>(placed: Placed<L>[], fps: number): Placed<L>[] {
  const over = placed
    .filter(({ layer }) => isTitle(layer) && TITLE_PLACES[0].includes(layer.style))
    .map(({ start, frames }) => [start, start + frames])
  return placed.flatMap((p) => {
    if (p.layer.auto !== true) return p
    const start = Math.max(p.start, ...over.filter(([first, end]) => first <= p.start && p.start < end).map(([, end]) => end))
    const frames = p.start + p.frames - start
    const own = (p.layer.end - p.layer.start) * fps
    const least = start > p.start ? LEFT_OF_TITLE * fps : Math.min(LEFT * fps, 0.9 * own)
    return frames >= least ? { ...p, start, frames } : []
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

/** The titles on screen at a frame: at most one at the top and one lower third. */
export function onScreen(placed: Placed<TitleLayer>[], frame: number): Placed<TitleLayer>[] {
  return TITLE_PLACES.flatMap((styles) => topAt(placed.filter((p) => styles.includes(p.layer.style)), frame) ?? [])
}

/** The B-roll on screen at a frame, lowest first: at most one of each placement. */
export function brollAt(placed: Placed<MediaLayer>[], frame: number): Placed<MediaLayer>[] {
  return PLACEMENTS.flatMap((placement) => topAt(placed.filter((p) => p.layer.placement === placement), frame) ?? [])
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

/** A place on the frame, from its top left, in the reel's pixels. */
export interface Box extends Size {
  x: number
  y: number
}

/** The render's size in pixels, as output_format in render.py. */
export function frameSize(aspect: ReelSettings['aspect'], resolution: number): Size {
  const [across, down] = aspect.split(':').map(Number)
  const scale = resolution / Math.min(across, down)
  return { width: roundEven((across * scale) / 2) * 2, height: roundEven((down * scale) / 2) * 2 }
}

/** Text a corner picture or a popup keeps off, as [top, bottom, right]: it starts at the left of the frame. */
export type Strip = [number, number, number]

/** The captions as the settings have them, or null without captions. */
export type CaptionsAt = { position: ReelSettings['captionPosition']; length: ReelSettings['captionLength'] } | null

/** A strip as wide as text can be: where it starts, how high it is and where it ends. band in captions.py. */
function captionBand(frame: Size, { position, length }: NonNullable<CaptionsAt>) {
  const { size, lines } = CAPTIONS[length]
  const height = roundEven(Math.max(24, Math.min(frame.width, frame.height) * size) * (0.8 * lines)) * 2
  const [topEdge, bottomEdge] = textEdges(frame)
  const y = { top: frame.height * topEdge, middle: (frame.height - height) / 2, bottom: frame.height * (1 - bottomEdge) - height }[position]
  return { y: roundEven(y / 2) * 2, height }
}

/** How far text keeps from the top and the bottom, and from the sides: edges and band in captions.py. */
const textEdges = (frame: Size) => (frame.height > frame.width ? [0.12, 0.2] : [0.08, 0.08])
const textMargin = (frame: Size) => roundEven((frame.width * 0.05) / 2) * 2

/** How high a title is, with a line for each of `levels`. _depth in layers.py. */
function titleDepth(levels: readonly (0 | 1)[], style: TitleLayer['style'], short: number): number {
  const text = levels.reduce<number>((sum, level) => sum + roundEven(roundEven(short * LINE_SIZES[style][level]) * 1.25), 0)
  return text + 2 * roundEven(short * PAD_Y[style]) + (style === 'headline' ? 2 * roundEven(short * RULE) : 0)
}

/** Where the titles of a style are drawn: next to the captions when those want the same place. _title_top in layers.py. */
function titleTop(style: TitleLayer['style'], frame: Size, captions: CaptionsAt): number {
  const short = Math.min(frame.width, frame.height)
  const [topEdge, bottomEdge] = textEdges(frame)
  const band = captions && captionBand(frame, captions)
  const gap = roundEven(short * 0.01)
  const even = (y: number) => Math.floor(Math.trunc(y) / 2) * 2
  if (style !== 'lower-third') return even(band && captions.position === 'top' ? band.y + band.height + gap : frame.height * topEdge)
  const height = titleDepth([0, 0, 1, 1], style, short)
  return even((band && captions.position === 'bottom' ? band.y - gap : frame.height * (1 - bottomEdge)) - height)
}

/**
 * The width of the widest line of the lower thirds, in the reel's pixels, or null when there is none. `measure` gives
 * a line's width in the bold font at a size. As layers._measured does.
 */
export function widestLowerThird(layers: TitleLayer[], frame: Size, measure: (text: string, size: number) => number): number | null {
  const short = Math.min(frame.width, frame.height)
  const widths = layers
    .filter((layer) => layer.style === 'lower-third')
    .flatMap(titleLines)
    .map(({ text, level }) => measure(text, roundEven(short * LINE_SIZES['lower-third'][level])))
  return widths.length ? Math.max(...widths) : null
}

/**
 * The text that is drawn low enough for a corner picture to meet it: the captions, as wide as they can be, and the
 * lower third when the reel has one, `lowerThird` being the width of its widest line. As layers.keep_off.
 */
export function keepOff(frame: Size, captions: CaptionsAt, lowerThird: number | null): Strip[] {
  const short = Math.min(frame.width, frame.height)
  const margin = textMargin(frame)
  const right = frame.width - margin
  const strips: Strip[] = []
  if (captions) {
    const { y, height } = captionBand(frame, captions)
    strips.push([y, y + height, right])
  }
  if (lowerThird !== null) {
    const y = titleTop('lower-third', frame, captions)
    // the accent bar, the padding either side and the text, which is shrunk when it would be wider than the frame
    const box = roundEven(short * RULE) + 2 * roundEven(short * 0.025) + roundEven(lowerThird)
    strips.push([y, y + titleDepth([0, 0, 1, 1], 'lower-third', short), Math.min(right, margin + box)])
  }
  return strips
}

/**
 * What a popup keeps off: the captions, and every one of the reel's titles there is while it shows. `measure` is as in
 * widestLowerThird. _beside in layers.py.
 */
export function beside(
  popup: Placed<MediaLayer>, titles: Placed<TitleLayer>[], frame: Size, captions: CaptionsAt, measure: (text: string, size: number) => number,
): Strip[] {
  const meanwhile = titles
    .filter((p) => p.start < popup.start + popup.frames && popup.start < p.start + p.frames)
    .map((p) => p.layer)
  const strips = keepOff(frame, captions, widestLowerThird(meanwhile, frame, measure))
  const depths = meanwhile
    .filter((layer) => layer.style !== 'lower-third')
    .map((layer) => ({ style: layer.style, levels: titleLines(layer).map((line) => line.level) }))
    .filter(({ levels }) => levels.length > 0)
    .map(({ style, levels }) => titleDepth(levels, style, Math.min(frame.width, frame.height)))
  if (depths.length > 0) {
    const y = titleTop('headline', frame, captions)
    strips.push([y, y + Math.max(...depths), frame.width - textMargin(frame)])
  }
  return strips
}

/** Left, top, right and bottom of a part of the frame, in hundredths. */
type Part = [number, number, number, number]
/** POPUPS in places.py: where a popup goes, in a tall or square frame and in a wide one. */
const POPUPS: Record<PopupSpot, [Part, Part]> = {
  top: [[8, 9, 92, 43], [25, 6, 75, 48]],
  low: [[8, 50, 92, 72], [25, 48, 75, 80]],
  left: [[5, 10, 55, 44], [4, 12, 42, 78]],
  right: [[45, 10, 95, 44], [58, 12, 96, 78]],
}

/** BEHIND in places.py: the part a picture behind whoever talks has to itself, by where they stand; null: none. */
const BEHIND: Record<SpeakerSpot, [Part | null, Part | null]> = {
  right: [[6, 7, 94, 43], [4, 8, 54, 78]],
  left: [[6, 7, 94, 43], [46, 8, 96, 78]],
  middle: [[6, 7, 94, 43], null],
  large: [null, null],
}
/** SAME_SHAPE in places.py: a picture this near the frame's shape fills it too. */
const SAME_SHAPE = 1.15

/** Whether there is room beside whoever talks: is_wide in places.py. */
export const isWide = (frame: Size) => frame.width >= 1.2 * frame.height

/** A part of the frame in the reel's pixels: its left and right, then its top and bottom. */
const sides = (frame: Size, [left, top, right, bottom]: Part) => [
  [(frame.width * left) / 100, (frame.width * right) / 100],
  [(frame.height * top) / 100, (frame.height * bottom) / 100],
]

/** Something of this shape as large as it can be between these, but not much larger than it is. _middle_of in places.py. */
function middleOf([x, endX]: number[], [y, endY]: number[], width: number, height: number): Box {
  const scale = Math.min((endX - x) / width, (endY - y) / height, 3)
  const [w, h] = [width, height].map((side) => Math.max(2, roundHalfUp((side * scale) / 2) * 2))
  return { x: roundHalfUp((x + (endX - x - w) / 2) / 2) * 2, y: roundHalfUp((y + (endY - y - h) / 2) / 2) * 2, width: w, height: h }
}

/** ALONE in cards.py: where the words of a graphic with nobody in front are. */
const ALONE: [Part, Part] = [[8, 24, 92, 64], [18, 14, 82, 80]]

/** The part of the frame the words of a graphic may take. _space in cards.py. */
export function cardSpace(frame: Size, layer: MediaLayer): Box {
  const { placement } = layer
  const wide = isWide(frame) ? 1 : 0
  const spot = placement === 'corner' ? 'top' : spotOf(layer)
  const part =
    placement === 'full' ? ALONE[wide]
    : placement === 'behind' ? (BEHIND[spot as SpeakerSpot][wide] ?? BEHIND.right[wide]!)
    : POPUPS[spot as PopupSpot][wide]
  const [[left, right], [top, bottom]] = sides(frame, part)
  return { x: left, y: top, width: right - left, height: bottom - top }
}

/** Where a picture of this shape goes behind someone standing at `spot`; null: it fills the frame. */
export function behindBox(frame: Size, width: number, height: number, spot: SpeakerSpot): Box | null {
  const own = BEHIND[spot][isWide(frame) ? 1 : 0]
  const alike = (width * frame.height) / (height * frame.width)
  if (own === null || (alike >= 1 / SAME_SHAPE && alike <= SAME_SHAPE)) return null
  const [across, down] = sides(frame, own)
  return middleOf(across, down, width, height)
}

/** Where a popup of this shape goes: fitted into its spot, less the text drawn there. popup_box in places.py. */
export function popupBox(frame: Size, width: number, height: number, spot: PopupSpot, avoid: Strip[]): Box {
  const [across, space] = sides(frame, POPUPS[spot][isWide(frame) ? 1 : 0])
  const [x] = across
  const gap = Math.min(frame.width, frame.height) * 0.01
  let [y, endY] = space
  for (const [begin, end, reach] of avoid) {
    if (reach <= x || end + gap <= y || begin - gap >= endY) continue
    if (begin + end < y + endY) y = end + gap
    else endY = begin - gap
  }
  if (endY - y < 0.1 * frame.height) [y, endY] = space
  return middleOf(across, [y, endY], width, height)
}

/**
 * Where a corner picture of this shape goes: at most 30% of the frame each way, at the bottom right, or as far up from
 * there as it takes to clear the text in `avoid` that reaches that far to the right. corner_box in places.py.
 */
export function cornerBox(frame: Size, width: number, height: number, avoid: Strip[]): Box {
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

/** Where B-roll of this size goes, clear of the text in `avoid`; null: it fills the frame. */
export function brollBox(layer: MediaLayer, { width, height }: Size, frame: Size, avoid: Strip[]): Box | null {
  const spot = spotOf(layer)
  if (layer.placement === 'corner') return cornerBox(frame, width, height, avoid)
  if (layer.placement === 'popup') return popupBox(frame, width, height, spot as PopupSpot, avoid)
  return layer.placement === 'behind' ? behindBox(frame, width, height, spot as SpeakerSpot) : null
}

/** At most two lines of about `chars`, longer when the text needs it, rather than one very long one. */
export function wrapTitle(text: string, chars: number): string[] {
  const words = text.split(' ')
  return wrap(words, Math.max(chars, Math.ceil([...text].length / 2)), () => ' ').map((line) => line.join(' '))
}

/** The lines of a title; level 0 is the title, 1 the second line. */
export function titleLines(layer: TitleLayer): { text: string; level: 0 | 1 }[] {
  return ([0, 1] as const).flatMap((level) => {
    const text = printable((level === 0 ? layer.text : layer.subtitle) ?? '')
    return text ? wrapTitle(text, LINE_CHARS[layer.style][level]).map((line) => ({ text: line, level })) : []
  })
}

/** The footage a layer goes on. */
interface Moment {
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
