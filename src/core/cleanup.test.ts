import { describe, expect, it } from 'vitest'
import { applySuggestions, findCleanups, findFillers, findPauses, secondsSaved, startsTicked } from './cleanup'
import type { Suggestion } from './cleanup'
import { parseCuts, serializeCuts } from './cutsFile'
import { scriptWords } from './script'
import type { Transcripts } from './script'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Transcript, Word } from './types'

function transcript(clip: string, words: Word[]): Transcript {
  return { version: 1, clip, size: 1, language: 'en', words, peaks: [] }
}
/** The text's words, one a second from 0.2 to 0.8. */
const said = (text: string, speaker: string | null = null): Word[] =>
  text.split(' ').map((word, i) => ({ start: i + 0.2, end: i + 0.8, text: word, speaker }))
/** Words from [start, end, text]. */
const timed = (...words: [number, number, string][]): Word[] => words.map(([start, end, text]) => ({ start, end, text, speaker: null }))

const cut = (id: string, start: number, end: number | null, file = 'a.mp4'): Cut => ({ id, file, start, end })
const project = (words: Word[], cuts = [cut('1', 0, words.at(-1)!.end + 0.2)]) => {
  const transcripts: Transcripts = { 'a.mp4': transcript('a.mp4', words) }
  return { cuts, transcripts, words: scriptWords(cuts, transcripts) }
}
const texts = (cuts: Cut[], transcripts: Transcripts) => scriptWords(cuts, transcripts).map((w) => w.word.text).join(' ')
const found = (text: string) => findFillers(project(said(text)).words)
const labels = (suggestions: Suggestion[]) => suggestions.map((s) => [s.kind, s.label, startsTicked(s)])
const times = (cuts: Cut[]) => cuts.map((c) => [c.start, c.end])

describe('findFillers', () => {
  it('finds the words that are always fillers, whatever their case and punctuation', () => {
    expect(labels(found('So, um, I started the company in, uh, 2019'))).toEqual([['filler', 'um', true], ['filler', 'uh', true]])
    expect(found('Umm UHH er, Erm. ah! hmm mm mhm')).toHaveLength(8)
  })

  it('leaves words that mean something', () => {
    expect(found('I like it')).toEqual([])
    expect(found('so you know the right kind of thing, actually')).toEqual([])
    expect(found('like, this')).toEqual([])
  })

  it('finds a phrase set off by commas on both sides, not ticked', () => {
    expect(labels(found('really, like, hard'))).toEqual([['filler', 'like', false]])
    expect(labels(found('it was, you know, fine and, I mean, good, sort of, kind of, odd'))).toEqual(
      ['you know', 'I mean', 'sort of', 'kind of'].map((label) => ['filler', label, false]),
    )
  })

  it('takes the first of words said twice in a row, the longest run first', () => {
    const { cuts, transcripts, words } = project(said('I think that, I think that the'))
    const repeats = findFillers(words)
    expect(labels(repeats)).toEqual([['repeat', 'I think that', true]])
    expect(texts(applySuggestions(cuts, repeats), transcripts)).toBe('I think that the')
  })

  it('leaves one of a word said three times', () => {
    const { cuts, transcripts, words } = project(said('the the the end'))
    expect(texts(applySuggestions(cuts, findFillers(words)), transcripts)).toBe('the end')
  })

  it('counts a repeat only within 0.6 s, by one speaker', () => {
    expect(findFillers(project(timed([0, 0.4, 'we'], [1, 1.4, 'we'])).words)).toHaveLength(1)
    expect(findFillers(project(timed([0, 0.4, 'we'], [1.1, 1.4, 'we'])).words)).toEqual([])
    const two = [...timed([0, 0.4, 'Yeah.']), { start: 0.5, end: 0.9, text: 'Yeah.', speaker: 'Bo' }]
    expect(findFillers(project(two).words)).toEqual([])
  })

  it('does not list a filler said twice as a repeat too', () => {
    expect(labels(found('um um'))).toEqual([['filler', 'um', true], ['filler', 'um', true]])
  })

  it('never looks across two cuts', () => {
    const words = said('we we, like, go')
    const apart = project(words, [cut('1', 0, 1), cut('2', 1, 2), cut('3', 2, 4)])
    expect(findFillers(apart.words)).toEqual([])
    expect(findPauses(project(timed([0, 0.4, 'a'], [3, 3.4, 'b']), [cut('1', 0, 1), cut('2', 2.5, 4)]).words, 0.7)).toEqual([])
  })

  it('offers nothing that no cut could tell from its neighbour', () => {
    expect(findFillers(project(timed([0, 0.4, 'go'], [0.2, 0.202, 'um'], [0.2, 0.204, 'on'])).words)).toEqual([])
  })
})

describe('findPauses', () => {
  const words = timed([0, 0.5, 'one'], [1.2, 1.5, 'two'], [3.5, 4, 'three'])

  it('shortens a pause longer than asked to 0.25 s, half on each side', () => {
    const { cuts, words: shown } = project(words)
    const pauses = findPauses(shown, 0.7)
    expect(labels(pauses)).toEqual([['pause', '2.0 s pause', true]])
    const [first, second] = applySuggestions(cuts, pauses)
    expect(Math.abs(first.end! - 1.5 + (3.5 - second.start) - 0.25)).toBeLessThanOrEqual(0.01)
    expect(Math.abs(first.end! - 1.625)).toBeLessThanOrEqual(0.01)
  })

  it('takes another length to keep', () => {
    const { words: shown } = project(words)
    expect(findPauses(shown, 0.5, 0.4)).toMatchObject([{ from: 0.7, to: 1 }, { from: 1.7, to: 3.3 }])
  })
})

describe('applySuggestions', () => {
  const words = timed([0.5, 0.9, 'um,'], [1, 1.4, 'we'], [1.5, 1.9, 'um,'], [3.4, 3.8, 'um,'], [3.9, 4.3, 'we'], [4.4, 4.8, 'go'])

  it('gives the same as applying them one at a time, in any order', () => {
    const { cuts, transcripts } = project(words)
    const all = findCleanups(cuts, transcripts, {})
    const together = times(applySuggestions(cuts, all))
    expect(times(applySuggestions(cuts, [...all].reverse()))).toEqual(together)
    let one = cuts
    // from the last backwards, so that the cut a suggestion names stays where it was
    for (const suggestion of [...all].sort((a, b) => b.from - a.from)) one = applySuggestions(one, [suggestion])
    expect(times(one)).toEqual(together)
    expect(texts(applySuggestions(cuts, all), transcripts)).toBe('we we go')
  })

  it('removes only words a chosen suggestion covers, and never writes an empty cut', () => {
    const crowded = timed([0, 0.3, 'um'], [0.3, 0.32, 'a'], [0.32, 0.6, 'um'], [0.6, 0.61, 'I'], [0.61, 0.9, 'um'], [2.5, 2.52, 'so'], [2.52, 2.8, 'uh'])
    const { cuts, transcripts } = project(crowded)
    const all = findCleanups(cuts, transcripts, {})
    const after = applySuggestions(cuts, all)
    expect(texts(after, transcripts)).toBe('a I so')
    for (const piece of after) expect(piece.end! - piece.start).toBeGreaterThan(MIN_CUT_SECONDS)
    const { doc, errors } = parseCuts(serializeCuts({ cuts: after, trailingComments: [] }))
    expect(errors).toEqual([])
    expect(texts(doc.cuts, transcripts)).toBe('a I so')
  })

  it('keeps the first piece as the cut it was, and leaves other cuts alone', () => {
    const transcripts = { 'a.mp4': transcript('a.mp4', said('go um now')) }
    const cuts = [{ ...cut('1', 0, 3), note: 'keep' }, cut('2', 5, 6)]
    const after = applySuggestions(cuts, findCleanups(cuts, transcripts, {}))
    expect(after[0]).toMatchObject({ id: '1', note: 'keep', start: 0 })
    expect(after[2]).toBe(cuts[1])
    expect(after).toHaveLength(3)
  })

  it('takes the short lead-in and tail along with the first and last word, as deleting them does', () => {
    const { cuts, transcripts } = project(said('um go uh'))
    expect(times(applySuggestions(cuts, findCleanups(cuts, transcripts, {})))).toEqual([[1, 2]])
    const only = project(said('um'))
    expect(applySuggestions(only.cuts, findCleanups(only.cuts, only.transcripts, {}))).toEqual([])
  })

  it('keeps a long lead-in and tail', () => {
    const { cuts, transcripts } = project(timed([5, 5.4, 'um'], [5.5, 6, 'go'], [6.1, 6.5, 'uh']), [cut('1', 0, 12)])
    expect(times(applySuggestions(cuts, findCleanups(cuts, transcripts, {})))).toEqual([[0, 5], [5.45, 6.05], [6.5, 12]])
  })

  it('handles a cut that runs to the end of its clip', () => {
    const { cuts, transcripts } = project(said('go uh'), [cut('1', 0, null)])
    expect(times(applySuggestions(cuts, findCleanups(cuts, transcripts, { 'a.mp4': 2 })))).toEqual([[0, 1]])
    expect(times(applySuggestions(cuts, findCleanups(cuts, transcripts, { 'a.mp4': 20 })))).toEqual([[0, 1], [1.8, null]])
    expect(times(applySuggestions(cuts, findCleanups(cuts, transcripts, {})))).toEqual([[0, 1]])
  })
})

describe('findCleanups', () => {
  it('names each suggestion by its words, so that it keeps its name when other cuts change', () => {
    const transcripts = { 'a.mp4': transcript('a.mp4', said('um go um now and um then')) }
    const whole = [cut('1', 0, 7)]
    const before = findCleanups(whole, transcripts, {}).map((s) => s.id)
    const split = [cut('9', 0, 3.5), cut('8', 3.5, 7)]
    expect(findCleanups(split, transcripts, {}).map((s) => s.id)).toEqual(before)
    // the same footage twice: two of each, told apart
    const twice = findCleanups([...whole, cut('2', 0, 7)], transcripts, {}).map((s) => s.id)
    expect(new Set(twice).size).toBe(6)
    expect(twice.slice(0, 3)).toEqual(before)
  })
})

describe('secondsSaved', () => {
  it('counts time that two suggestions share once', () => {
    const { cuts, transcripts } = project(timed([0, 0.4, 'go'], [2, 2.4, 'um'], [2.5, 3, 'on']), [cut('1', 0, 3)])
    const all = findCleanups(cuts, transcripts, {})
    expect(all.map((s) => s.kind)).toEqual(['pause', 'filler'])
    const [pause, filler] = all
    // the filler's 1.2 to 2.45 overlaps the pause's 0.53 to 1.88
    expect(secondsSaved(cuts, [pause], transcripts, {})).toBeCloseTo(1.35, 1)
    expect(secondsSaved(cuts, [filler], transcripts, {})).toBeCloseTo(1.25, 1)
    expect(secondsSaved(cuts, all, transcripts, {})).toBeCloseTo(1.92, 1)
  })

  it('measures a cut to the end of its clip', () => {
    const { cuts, transcripts } = project(said('go uh'), [cut('1', 0, null)])
    expect(secondsSaved(cuts, findCleanups(cuts, transcripts, { 'a.mp4': 2 }), transcripts, { 'a.mp4': 2 })).toBeCloseTo(1)
  })
})

describe('any crowded script', () => {
  it('never loses a word that no suggestion covers, and always writes a list that reads back the same', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const vocabulary = ['um', 'uh,', 'we', 'we', 'go', 'like,', 'so,', 'the']
    for (let round = 0; round < 300; round++) {
      let at = random(3) / 10
      const words = Array.from({ length: 3 + random(20) }, () => {
        const start = Math.max(0, at + [0, 0, 0.01, 0.2, 1.5][random(5)])
        const end = start + [0.004, 0.02, 0.3, 0.6][random(4)]
        at = end - [0, 0, 0.1][random(3)]
        return { start, end, text: vocabulary[random(vocabulary.length)], speaker: null }
      })
      const middles = words.map((w) => (w.start + w.end) / 2)
      const split = Math.max(0.1, Math.round((middles[random(words.length)] + 0.01) * 100) / 100)
      const { cuts, transcripts } = project(words, [cut('1', 0, split), cut('2', split, null)])
      const chosen = findCleanups(cuts, transcripts, {}).filter(() => random(3) > 0)
      const after = applySuggestions(cuts, chosen)

      const covered = (w: { cutIndex: number; word: Word }) => {
        const middle = (w.word.start + w.word.end) / 2
        return chosen.some((s) => s.cutIndex === w.cutIndex && middle >= s.from - 1e-6 && middle < s.to - 1e-6)
      }
      const kept = scriptWords(cuts, transcripts).filter((w) => !covered(w))
      const shown = new Set(scriptWords(after, transcripts).map((w) => w.index))
      expect(kept.filter((w) => !shown.has(w.index)), `round ${round}`).toEqual([])
      for (const piece of after) expect((piece.end ?? Infinity) - piece.start, `round ${round}`).toBeGreaterThan(MIN_CUT_SECONDS)
      const { doc, errors } = parseCuts(serializeCuts({ cuts: after, trailingComments: [] }))
      expect(errors).toEqual([])
      expect(scriptWords(doc.cuts, transcripts).map((w) => w.index)).toEqual(scriptWords(after, transcripts).map((w) => w.index))
    }
  })
})
