/** The edit as a strip: where each cut's block is, what its waveform shows and how its edges can be moved. */
import { lookup } from './lookup'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Transcript } from './types'

/** How long a block is drawn for a cut to the end of a clip nothing is known about. */
export const UNKNOWN_SECONDS = 5
/** The width of a cut that plays nothing (it starts past its clip's end), so that it can still be seen. */
const EMPTY_PX = 8
/** Loudness values a second in a transcript. */
const PEAKS_A_SECOND = 20
/** The shortest a trim leaves a cut: a hundredth over what reel_maker.py refuses. */
const SHORTEST = MIN_CUT_SECONDS + 0.01

export type Side = 'start' | 'end'

export interface Block {
  cutIndex: number
  x: number
  width: number
}

/** How long a cut's block stands for. */
export function blockSeconds(cut: Cut, duration: number | undefined): number {
  const end = cut.end === null ? duration : Math.min(cut.end, duration ?? Infinity)
  return end === undefined ? UNKNOWN_SECONDS : Math.max(0, end - cut.start)
}

/** The cuts' blocks, end to end in the order they play. */
export function layout(cuts: Cut[], durations: Record<string, number>, pxPerSecond: number): Block[] {
  let x = 0
  return cuts.map((cut, cutIndex) => {
    const width = blockSeconds(cut, lookup(durations, cut.file)) * pxPerSecond || EMPTY_PX
    const block = { cutIndex, x, width }
    x += width
    return block
  })
}

/** The loudness (0..100) of the cut's part of its clip, one value for each column; none without a transcript. */
export function peaksFor(cut: Cut, transcript: Transcript | undefined, columns: number): number[] {
  const peaks = transcript?.peaks
  if (!peaks?.length) return []
  const first = cut.start * PEAKS_A_SECOND
  const step = (Math.max(cut.end ?? peaks.length / PEAKS_A_SECOND, cut.start) * PEAKS_A_SECOND - first) / columns
  return Array.from({ length: columns }, (_, column) => {
    const from = Math.floor(first + column * step + 1e-6)
    const to = Math.max(from + 1, Math.ceil(first + (column + 1) * step - 1e-6))
    let loudest = 0
    for (let i = from; i < to && i < peaks.length; i++) loudest = Math.max(loudest, peaks[i])
    return loudest
  })
}

/**
 * Whether an edge can be moved without guessing: an end needs the clip's length, to stop there; a start needs to know
 * where its cut ends.
 */
export function canTrim(cut: Cut, side: Side, duration: number | undefined): boolean {
  return duration !== undefined || (side === 'start' && cut.end !== null)
}

/**
 * The change that puts an edge of a cut at `time`, held inside the clip and to the minimum length, or null when that
 * changes nothing or the edge can't be trimmed. Times are whole thousandths, which cuts.txt keeps exactly, so the
 * same words are in the cut after a save and reload.
 */
export function trimEdge(cut: Cut, side: Side, time: number, duration: number | undefined): { start: number } | { end: number } | null {
  if (!canTrim(cut, side, duration)) return null
  const down = (seconds: number) => Math.floor(seconds * 1000 + 1e-6) / 1000
  const wanted = Math.round(time * 1000) / 1000
  if (side === 'start') {
    const last = down(Math.min(cut.end ?? Infinity, duration ?? Infinity) - SHORTEST)
    const start = Math.min(Math.max(wanted, 0), Math.max(cut.start, last))
    return start === cut.start ? null : { start }
  }
  const last = down(duration as number)
  const first = Math.min(cut.end ?? last, Math.ceil((cut.start + SHORTEST) * 1000 - 1e-6) / 1000)
  if (first > last) return null
  const end = Math.max(Math.min(wanted, last), first)
  return end === cut.end || (cut.end === null && end === last) ? null : { end }
}

/**
 * `frames` further on from a time, on the frame grid of the render. Counting whole frames, not adding up fractions of
 * a second, so that many presses don't drift.
 */
export function frameStep(time: number, frames: number, fps: number): number {
  return Math.round(((Math.round(time * fps) + frames) / fps) * 1000) / 1000
}
