/** Several cameras on one conversation (settings.angles): the first is the main one, which the edit is cut from. */
import { clipName, durationOf, nameOf } from './clipName'
import { cutSeconds } from './playback'
import type { CameraAngle, Cut, Transcript } from './types'

/** MAX_ANGLES in settings.py. */
export const MAX_CAMERAS = 4

/** The main camera's clip; null while there are too few cameras to change between. */
export const mainCamera = (angles: CameraAngle[]) => (angles.length > 1 ? nameOf(angles[0].file) : null)

/** Who speaks in a transcript, in the order they are first heard. */
export const speakersIn = (transcript: Transcript) => [...new Set(transcript.words.flatMap((word) => word.speaker ?? []))]

/** A name the speaker detection gives. In another clip's script the same one can be another person. */
const AUTOMATIC = /^Speaker \d+$/

/**
 * The cameras' speakers read against a new main clip's script: automatic names are cleared, and so are typed names it
 * doesn't have (kept while it has no script to tell).
 */
export function clearNames(angles: CameraAngle[], transcript?: Transcript): CameraAngle[] {
  const speakers = transcript && speakersIn(transcript)
  return angles.map((angle) => {
    const { speaker } = angle
    const kept = speaker === null || (!AUTOMATIC.test(speaker) && (!speakers || speakers.includes(speaker)))
    return kept ? angle : { ...angle, speaker: null }
  })
}

/** The clip the edit holds most of, to suggest as the main camera; the first where it holds none of them. */
export function suggestMain(files: string[], cuts: Cut[], durations: Record<string, number>): string {
  const held = (file: string) =>
    cuts
      .filter((cut) => nameOf(cut.file) === nameOf(file))
      .reduce((sum, cut) => sum + (cutSeconds(cut, durations) ?? durationOf(durations, file) ?? 0), 0)
  return files.reduce((best, file) => (held(file) > held(best) ? file : best))
}

/**
 * The cameras after speakers were renamed in a transcript: when that is the main clip's and a camera's speaker says
 * no word any more, the camera takes the name those words have now. The same list when nothing follows.
 */
export function followRename(angles: CameraAngle[], before: Transcript, after: Transcript): CameraAngle[] {
  if (!angles[0] || clipName(angles[0].file) !== after.clip || before.words.length !== after.words.length) return angles
  const still = new Set(speakersIn(after))
  let followed = false
  const next = angles.map((angle) => {
    const at = before.words.findIndex((word) => word.speaker === angle.speaker)
    if (angle.speaker === null || at < 0 || still.has(angle.speaker)) return angle
    followed = true
    return { ...angle, speaker: after.words[at].speaker }
  })
  return followed ? next : angles
}
