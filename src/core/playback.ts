/** Where the edit is when it is played: "edit time" counts from the start of the reel, "source time" within a clip. */
import { durationOf } from './clipName'
import type { ScriptWord } from './script'
import type { Cut } from './types'

/** Seconds by clip name. */
type Durations = Record<string, number>

/** One word of the edit, timed in edit time. */
export interface TimedWord {
  key: string
  start: number
  end: number
  text: string
  /** Who says it, when the transcript names them. */
  speaker?: string | null
}

/** The length given to a cut that runs to the end of a clip not measured yet: far past any real one. */
const NOT_YET_KNOWN = 1e6
/** Allows for floating point, and for the player rounding a time it was given. */
const EPS = 1e-3

/** How long a cut plays, never past its clip's end; undefined when it runs to the end of a clip of unknown length. */
export function cutSeconds(cut: Cut, durations: Durations): number | undefined {
  const end = Math.min(cut.end ?? Infinity, durationOf(durations, cut.file) ?? Infinity)
  return end === Infinity ? undefined : Math.max(0, end - cut.start)
}

const lengthOf = (cut: Cut, durations: Durations) => cutSeconds(cut, durations) ?? NOT_YET_KNOWN

/** The edit time each cut starts at, and after the last the length of the edit. */
export function cutStarts(cuts: Cut[], durations: Durations): number[] {
  const starts = [0]
  for (const cut of cuts) starts.push(starts[starts.length - 1] + lengthOf(cut, durations))
  return starts
}

/** The cut and source time at an edit time; null before the start and from the end on. */
export function locate(cuts: Cut[], durations: Durations, at: number): { cutIndex: number; time: number } | null {
  if (at < 0) return null
  let offset = 0
  for (let cutIndex = 0; cutIndex < cuts.length; cutIndex++) {
    const next = offset + lengthOf(cuts[cutIndex], durations)
    if (at < next) return { cutIndex, time: cuts[cutIndex].start + (at - offset) }
    offset = next
  }
  return null
}

/** The edit time of a source time in one cut, held inside that cut. cuts.length gives the length of the edit. */
export function editTime(cuts: Cut[], durations: Durations, cutIndex: number, time: number): number {
  const offset = cutStarts(cuts.slice(0, cutIndex), durations).at(-1)!
  const cut = cuts[cutIndex]
  return cut ? offset + Math.min(Math.max(time - cut.start, 0), lengthOf(cut, durations)) : offset
}

/** One line, without control characters and half characters, as captions.printable gives it. */
export const printable = (text: string) => text.split(/\s+/).join(' ').replace(/[\p{Cc}\p{Cs}]/gu, '').trim()

/** The words the edit says, in order. The rules are reel_words in captions.py, so preview and render agree. */
export function editWords(words: ScriptWord[], cuts: Cut[], durations: Durations): TimedWord[] {
  const offsets = cutStarts(cuts, durations)
  const timed = words.flatMap(({ key, cutIndex, word }) => {
    const text = printable(word.text)
    if (!text) return []
    const cut = cuts[cutIndex]
    const at = (time: number) => offsets[cutIndex] + Math.min(Math.max(time - cut.start, 0), lengthOf(cut, durations))
    return [{ key, cutIndex, start: at(word.start), end: at(word.end), text, speaker: word.speaker || undefined }]
  })
  timed.sort((a, b) => a.cutIndex - b.cutIndex || a.start - b.start)
  return timed.map(({ key, start, end, text, speaker }) => ({ key, start, end, text, speaker }))
}

/** The word being said at an edit time, if any. */
export function wordAt(words: TimedWord[], at: number): TimedWord | undefined {
  const word = words[words.findLastIndex((w) => w.start <= at + EPS)]
  return word && at < word.end ? word : undefined
}
