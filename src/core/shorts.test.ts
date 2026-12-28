import keep from '../../assets/script/tests/keep_cases.json'
import cases from '../../assets/script/tests/short_names.json'
import { parseCuts, serializeCuts } from './cutsFile'
import { scriptWords } from './script'
import { shortCuts, shortNameProblem, shortNames, shortSettings } from './shorts'
import { DEFAULT_SETTINGS } from './types'
import type { Transcript } from './types'

describe('shortNameProblem (the same cases as the scripts)', () => {
  it.each(cases.names)('$name: $ok', ({ name, ok }) => {
    expect(shortNameProblem(name) === null).toBe(ok)
  })

  it.each(cases.taken)('$name beside $others: $ok', ({ name, others, ok }) => {
    expect(shortNameProblem(name, others) === null).toBe(ok)
  })
})

it('takes the shorts from the cut lists in shorts/, by name, leaving out bad names', () => {
  const files = ['zed.txt', 'Apple.txt', 'apple.mp4', 'reel.txt', 'a.b.txt', '._zed.txt', 'zed.settings.json', 'only.mp4']
  expect(shortNames(files)).toEqual(['Apple', 'zed'])
})

it('gives a new short nothing that would cut it short', () => {
  const main = {
    ...DEFAULT_SETTINGS, aspect: '16:9' as const, maxLength: 30, removeSilence: true, beatSync: true, cutTimes: [1],
    music: 'song.mp3', studioSound: true, background: 'blur', reference: 'a.mp4', voiceover: 'me.m4a', matchPacing: true,
    angles: [{ file: 'a.mp4', speaker: 'Ann' }, { file: 'b.mp4', speaker: null }],
  }
  expect(shortSettings(main)).toEqual({
    ...main, aspect: '9:16', captions: true, maxLength: null, removeSilence: false, beatSync: false, cutTimes: [],
    matchPacing: false, reference: null, voiceover: null, voiceoverStart: 0,
  })
})

describe('shortCuts', () => {
  const transcript = (clip: string, texts: string[]): Transcript => ({
    version: 1, clip, size: 1, language: 'en', peaks: [],
    words: texts.map((text, i) => ({ start: i, end: i + 0.8, text, speaker: null })),
  })
  const transcripts = { 'a.mp4': transcript('a.mp4', ['one', 'two', 'three', 'four', 'five']), 'b.mp4': transcript('b.mp4', ['six', 'seven']) }
  const { doc } = parseCuts('# intro\na.mp4 0 5\n# no words\nc.mp4 0 3\nb.mp4 0 end\n')
  const words = scriptWords(doc.cuts, transcripts)
  const texts = (list: string) => {
    const cuts = parseCuts(list).doc.cuts
    return scriptWords(cuts, transcripts).map((word) => word.word.text)
  }
  const made = (...chosen: string[]) =>
    serializeCuts({ cuts: shortCuts(doc.cuts, words.filter((word) => chosen.includes(word.word.text)), transcripts), trailingComments: [] })

  it('plays exactly the selected words, with the edges deleting the rest would give, after a save and reload', () => {
    expect(texts(made('two', 'three'))).toEqual(['two', 'three'])
    expect(made('two', 'three')).toBe('# intro\na.mp4 0:00.90 0:02.90\n')
  })

  it('keeps several stretches in the order they play, and leaves out footage between them that has no words', () => {
    expect(texts(made('one', 'four', 'five', 'six'))).toEqual(['one', 'four', 'five', 'six'])
    expect(made('five', 'six')).not.toContain('c.mp4')
  })

  it('takes a whole cut as it is written', () => {
    expect(made('six', 'seven')).toBe('b.mp4 0 end\n')
  })
})

describe('the same cases as script.py', () => {
  const transcripts = Object.fromEntries(Object.entries(keep.transcripts).map(([clip, words]) => [clip, {
    version: 1, clip, size: 1, language: 'en', peaks: [],
    words: (words as [number, number, string][]).map(([start, end, text]) => ({ start, end, text, speaker: null })),
  } satisfies Transcript]))
  const { doc } = parseCuts(keep.cuts)
  const words = scriptWords(doc.cuts, transcripts)

  it.each(keep.selections)('a short of $words', (selection) => {
    const chosen = words.filter((word) => selection.words.includes(word.word.text))
    const cuts = shortCuts(doc.cuts, chosen, transcripts)
    expect(serializeCuts({ cuts, trailingComments: [] })).toBe(selection.short)
  })

  it('gives a short the same options', () => {
    expect(shortSettings(DEFAULT_SETTINGS)).toEqual({ ...DEFAULT_SETTINGS, ...keep.shortSettings })
  })

  it.each(keep.shortHooks as [string | null, string | null][])('opens a short with its own first words, not the title %j of the main video', (main, hook) => {
    expect(shortSettings({ ...DEFAULT_SETTINGS, hook: main }).hook).toBe(hook)
  })
})
