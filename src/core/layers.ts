/**
 * Where titles land in the edit, for the preview and the script. A copy of place, in_turn and wrap in
 * assets/script/layers.py: change them together.
 */
import { wrap } from './captions'
import { clipName, nameOf } from './clipName'
import { cutSeconds, locate, printable } from './playback'
import type { ScriptWord } from './script'
import type { Cut, Layer, LayerBase, TitleLayer } from './types'

/** Characters in a title, and in its second line: MAX_TEXT in layers.py. */
export const TITLE_CHARS = 100
/** MIN_SECONDS in layers.py: less than this left of a layer at the edge of a cut is not shown. */
const MIN_SECONDS = 0.1
/** How many characters a line of each style holds: the title's, then the second line's (LOOKS in layers.py). */
const LINE_CHARS = { headline: [20, 32], 'lower-third': [26, 36] } as const
/** A word this much later than the one before is another part of the footage, not the same moment. */
const SAME_MOMENT_SECONDS = 10

export const isTitle = (layer: Layer): layer is TitleLayer => layer.kind === 'title'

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

/** The one of a style shown at a frame: the latest to start, the last in the file among those that start together. */
function topAt(placed: Placed<TitleLayer>[], frame: number): Placed<TitleLayer> | undefined {
  let top: Placed<TitleLayer> | undefined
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
 * The titles to show a chip for before each word of the script, by the word's place: at the first word of each
 * stretch of the script that the title is on.
 */
export function chipsFor(titles: TitleLayer[], words: ScriptWord[]): Map<number, TitleLayer[]> {
  const chips = new Map<number, TitleLayer[]>()
  if (titles.length === 0) return chips
  const names = words.map((w) => nameOf(w.file))
  for (const layer of titles) {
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
