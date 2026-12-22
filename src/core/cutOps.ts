import { durationOf, nameOf } from './clipName'
import { newId } from './id'
import { MIN_CUT_SECONDS } from './types'
import type { Cut } from './types'

/** reel_maker.py tolerates an end this far past the clip's length before it warns. */
const END_SLACK_SECONDS = 0.05

function assertIndex(cuts: Cut[], index: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= cuts.length) {
    throw new RangeError(`There is no cut at index ${index}`)
  }
}

/** Seconds a cut plays: (end ?? clipDuration) - start. */
export function cutLength(cut: Cut, clipDuration: number): number {
  return (cut.end ?? clipDuration) - cut.start
}

/** Sum of all cut lengths; a cut whose file is not in `durations` counts 0. */
export function totalLength(cuts: Cut[], durations: Record<string, number>): number {
  return cuts.reduce((sum, cut) => {
    const duration = durationOf(durations, cut.file)
    return duration === undefined ? sum : sum + Math.max(0, cutLength(cut, duration))
  }, 0)
}

/** Applies a new start and/or end, clamped to 0..clipDuration. Throws RangeError if the result is not longer than MIN_CUT_SECONDS. */
export function trimCut(cut: Cut, patch: { start?: number; end?: number | null }, clipDuration: number): Cut {
  const start = Math.max(0, patch.start ?? cut.start)
  const requestedEnd = patch.end === undefined ? cut.end : patch.end
  const end = requestedEnd === null ? null : Math.min(requestedEnd, clipDuration)
  if ((end ?? clipDuration) - start <= MIN_CUT_SECONDS) {
    throw new RangeError(`A cut must be longer than ${MIN_CUT_SECONDS} s (start ${start}, end ${end ?? 'end'})`)
  }
  return { ...cut, start, end }
}

/** Moves the cut at `from` so it ends up at index `to`. Throws RangeError for an index that is not a cut. */
export function moveCut(cuts: Cut[], from: number, to: number): Cut[] {
  assertIndex(cuts, from)
  assertIndex(cuts, to)
  const result = [...cuts]
  const [moved] = result.splice(from, 1)
  result.splice(to, 0, moved)
  return result
}

/** Splits cuts[index] at absolute source time `at`; both halves must be longer than MIN_CUT_SECONDS. The second half gets a new id. */
export function splitCut(cuts: Cut[], index: number, at: number, clipDuration: number): Cut[] {
  assertIndex(cuts, index)
  const cut = cuts[index]
  if (at - cut.start <= MIN_CUT_SECONDS || (cut.end ?? clipDuration) - at <= MIN_CUT_SECONDS) {
    throw new RangeError(`Can't split at ${at}: both halves must be longer than ${MIN_CUT_SECONDS} s`)
  }
  const first: Cut = { ...cut, end: at }
  const second: Cut = { id: newId(), file: cut.file, start: at, end: cut.end }
  return [...cuts.slice(0, index), first, second, ...cuts.slice(index + 1)]
}

/** Inserts a copy of cuts[index] right after it, with a new id. The note is copied too. */
export function duplicateCut(cuts: Cut[], index: number): Cut[] {
  assertIndex(cuts, index)
  return [...cuts.slice(0, index + 1), { ...cuts[index], id: newId() }, ...cuts.slice(index + 1)]
}

/** Removes cuts[index]. */
export function removeCut(cuts: Cut[], index: number): Cut[] {
  assertIndex(cuts, index)
  return cuts.filter((_, i) => i !== index)
}

/** Spare seconds under the cap (positive) or seconds over it (negative); null when there is no cap. */
export function capDelta(total: number, maxLength: number | null): number | null {
  return maxLength === null ? null : maxLength - total
}

export type Warning = { cutId: string; kind: 'unknown-clip' | 'past-end' | 'crosses-cap' }

/**
 * Problems to show on the shot list, in cut order.
 *  - unknown-clip: the file is not in the folder (`clips` when given, else: it has no entry in `durations`)
 *  - past-end: end > duration + 0.05, or an open-ended cut whose start is at or past the clip's end
 *  - crosses-cap: the FIRST cut whose running total goes over maxLength (exactly on the cap is fine)
 */
export function validateCuts(cuts: Cut[], durations: Record<string, number>, maxLength: number | null, clips?: string[]): Warning[] {
  const warnings: Warning[] = []
  let running = 0
  let capReported = false
  for (const cut of cuts) {
    const duration = durationOf(durations, cut.file)
    const missing = clips ? !clips.includes(nameOf(cut.file)) : duration === undefined
    if (missing) warnings.push({ cutId: cut.id, kind: 'unknown-clip' })
    if (duration !== undefined && !missing) {
      const pastEnd = cut.end === null ? cut.start >= duration : cut.end > duration + END_SLACK_SECONDS
      if (pastEnd) warnings.push({ cutId: cut.id, kind: 'past-end' })
      running += Math.max(0, cutLength(cut, duration))
    }
    if (maxLength !== null && !capReported && running > maxLength) {
      capReported = true
      warnings.push({ cutId: cut.id, kind: 'crosses-cap' })
    }
  }
  return warnings
}
