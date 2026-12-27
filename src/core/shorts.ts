/**
 * Shorts: other versions of the edit from the same footage. One is shorts/<name>.txt with its options in
 * shorts/<name>.settings.json, rendered to shorts/<name>.mp4; the clips, transcripts and layers are the project's.
 */
import { removeWords, scriptWords } from './script'
import type { ScriptWord, Transcripts } from './script'
import type { Cut, ReelSettings } from './types'

export const SHORTS_FOLDER = 'shorts'
export const NAME_CHARS = 60

/** Two names with one key are one file on a Mac, which takes no notice of case. */
export const nameKey = (name: string) => name.normalize('NFC').toUpperCase().toLowerCase()

/**
 * Why `name` can't be a short's (it names its files), or null. `others` are the names taken.
 * assets/script/settings.py has the same rule, pinned by assets/script/tests/short_names.json.
 */
export function shortNameProblem(name: string, others: string[] = []): string | null {
  if (!name) return 'Give it a name.'
  if (name !== name.trim()) return "A name can't start or end with a space."
  if ([...name].length > NAME_CHARS) return `A name can be ${NAME_CHARS} characters at most.`
  if (!/^[\p{L}\p{M}\p{Nd} _-]+$/u.test(name)) return 'A name can have only letters, digits, spaces, - and _.'
  if (nameKey(name) === 'reel') return '"reel" is what the main video\'s files are called.'
  if (nameKey(name) === 'chapters') return '"chapters" is taken by the list of chapters in exports/.'
  if (others.some((other) => nameKey(other) === nameKey(name))) return 'There is already a short with that name (capitals make no difference).'
  return null
}

/** The shorts among the file names in shorts/: the cut lists with a usable name, in name order. */
export function shortNames(files: string[]): string[] {
  const stems = files.filter((file) => file.endsWith('.txt') && !file.startsWith('.')).map((file) => file.slice(0, -4))
  const names: string[] = []
  for (const stem of stems.sort((a, b) => (nameKey(a) < nameKey(b) ? -1 : 1))) {
    if (shortNameProblem(stem, names) === null) names.push(stem)
  }
  return names
}

/**
 * A new short's options: the open version's, but tall and captioned, and with nothing that would cut it short or
 * lay the main edit's words over it (the length cap, pause removal, beat and pace matching, the voiceover). Where that
 * one opens with a title, the short opens with the first thing said in it. options in assets/script/shorts.py.
 */
export function shortSettings(settings: ReelSettings): ReelSettings {
  return {
    ...settings,
    aspect: '9:16',
    captions: true,
    maxLength: null,
    removeSilence: false,
    beatSync: false,
    cutTimes: [],
    matchPacing: false,
    reference: null,
    voiceover: null,
    voiceoverStart: 0,
    hook: settings.hook === null ? null : '',
  }
}

/** The cuts that play exactly the selected words: what deleting every other word would leave of the cuts they are in. */
export function shortCuts(cuts: Cut[], selected: ScriptWord[], transcripts: Transcripts): Cut[] {
  const keys = new Set(selected.map((word) => word.key))
  const homes = new Set(selected.map((word) => word.cutIndex))
  const others = scriptWords(cuts, transcripts).filter((word) => !keys.has(word.key))
  return removeWords(cuts.filter((_, i) => homes.has(i)), others, transcripts)
}
