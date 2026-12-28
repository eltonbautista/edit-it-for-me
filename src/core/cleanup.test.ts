import { describe, expect, it } from 'vitest'
import { applySuggestions, findCleanups, findFillers, findPauses, findRetakes, isTicked, NO_TICKS, secondsSaved, setTick, startsTicked } from './cleanup'
import type { Suggestion } from './cleanup'
import { duplicateCut, moveCut, removeCut, splitCut, trimCut } from './cutOps'
import { parseCuts, serializeCuts } from './cutsFile'
import { insertCuts, removeWords, scriptWords, takeWords } from './script'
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

describe('findCleanups in other languages', () => {
  const ticks = (language: string | null, text = 'Er ging um die Ecke') => {
    const words = said(text)
    const cuts = [cut('1', 0, words.at(-1)!.end + 0.2)]
    return labels(findCleanups(cuts, { 'a.mp4': { ...transcript('a.mp4', words), language } }, {}))
  }

  it.each(['de', 'pt', 'fr'])('offers what would be an English filler unticked in %s', (language) => {
    expect(ticks(language)).toEqual([['filler', 'Er', false], ['filler', 'um', false]])
  })

  it.each(['en', 'EN', null])('ticks fillers when the language is %s', (language) => {
    expect(ticks(language)).toEqual([['filler', 'Er', true], ['filler', 'um', true]])
  })

  it('still ticks a word said twice', () => {
    expect(ticks('de', 'ich ich gehe')).toEqual([['repeat', 'ich', true]])
  })
})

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
    const before = findCleanups(whole, transcripts, {})
    const split = [cut('9', 0, 3.5), cut('8', 3.5, 7)]
    expect(findCleanups(split, transcripts, {}).map((s) => s.name)).toEqual(before.map((s) => s.name))
    // the same footage twice: two of each, under one name and told apart by their cuts
    const twice = findCleanups([...whole, cut('2', 0, 7)], transcripts, {})
    expect(new Set(twice.map((s) => s.id)).size).toBe(6)
    expect(new Set(twice.map((s) => s.name)).size).toBe(3)
    expect(twice.slice(0, 3).map((s) => s.id)).toEqual(before.map((s) => s.id))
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

  it('stops at the clip’s end where a cut is written to run past it', () => {
    const { cuts, transcripts } = project(said('go uh'), [cut('1', 0, 999)])
    const durations = { 'a.mp4': 2 }
    const all = findCleanups(cuts, transcripts, durations)
    expect(times(applySuggestions(cuts, all))).toEqual([[0, 1]]) // the short tail goes with the last word
    expect(secondsSaved(cuts, all, transcripts, durations)).toBeCloseTo(1)
  })

  it('measures a cut to the end of its clip', () => {
    const { cuts, transcripts } = project(said('go uh'), [cut('1', 0, null)])
    expect(secondsSaved(cuts, findCleanups(cuts, transcripts, { 'a.mp4': 2 }), transcripts, { 'a.mp4': 2 })).toBeCloseTo(1)
  })
})

/** Retakes as [the take removed, the take kept]. */
const pairs = (suggestions: Suggestion[]) => suggestions.map((s) => [s.label, s.retake!.kept.text])
const retakesIn = ({ words, transcripts, cuts }: ReturnType<typeof project>) => findRetakes(words, transcripts, cuts)
const retakes = (text: string) => pairs(retakesIn(project(said(text))))
const retakesOf = (cuts: Cut[], transcripts: Transcripts) => findRetakes(scriptWords(cuts, transcripts), transcripts, cuts)
const only = (cuts: Cut[], transcripts: Transcripts) => findCleanups(cuts, transcripts, {}).filter((s) => s.kind === 'retake')

describe('findRetakes', () => {
  it('keeps the last of three tries, offering each earlier one apart', () => {
    const last = 'We started the company in 2019.'
    expect(retakes(`We started a company in 2019. We start the company in 2019. ${last}`)).toEqual([
      ['We started a company in 2019.', last],
      ['We start the company in 2019.', last],
    ])
  })

  it('finds a false start of four words', () => {
    const full = 'I think we should talk about what happened next year.'
    expect(retakes(`I think we should. ${full}`)).toEqual([['I think we should.', full]])
    expect(retakes(`I think we. ${full}`)).toEqual([])
  })

  it('leaves what is too short to be a take', () => {
    expect(retakes('Thank you. Thank you.')).toEqual([])
  })

  it('leaves two sentences that only open alike, and lists with parallel wording', () => {
    expect(retakes('I want to go home. I want to eat some food now.')).toEqual([])
    expect(retakes('The first thing is speed. The second thing is price.')).toEqual([])
  })

  it('takes 0.7 of the words being shared, in order, whatever their case and punctuation', () => {
    // 7 of 10 and 10: exactly 0.7
    expect(retakes('A b c d e f g x y z. q, A B "C" d E f g r s!')).toHaveLength(1)
    expect(retakes('A b c d e f w x y z. q A B C d E f r s t.')).toEqual([])
    expect(retakes('g f e d c b a. a b c d e f g.')).toEqual([])
  })

  it('looks no further than the next four sentences', () => {
    const others = ['Red dogs run.', 'Cold rain falls.', 'Old men sing.', 'New cars stop.']
    expect(retakes(`We built the tunnel. ${others.slice(0, 3).join(' ')} We built the tunnel.`)).toHaveLength(1)
    expect(retakes(`We built the tunnel. ${others.join(' ')} We built the tunnel.`)).toEqual([])
  })

  it('never removes the last of a chain', () => {
    // the first is like the second and not the third
    const text = 'a b c d e f g. a b c d e x y. h c d e x y z.'
    expect(retakes('a b c d e f g. h c d e x y z.')).toEqual([])
    expect(retakes(text).map(([, kept]) => kept)).toEqual(['h c d e x y z.', 'h c d e x y z.'])
  })

  it('ends a sentence at a pause over 0.7 s', () => {
    const at = (gap: number) =>
      retakesIn(project(timed([0, 0.4, 'we'], [0.5, 0.9, 'built'], [1, 1.4, 'it'], [1.4 + gap, 2.4 + gap, 'we'],
        [2.5 + gap, 2.9 + gap, 'built'], [3 + gap, 3.4 + gap, 'it'])))
    expect(at(0.8)).toHaveLength(1)
    expect(at(0.7)).toEqual([])
  })

  it('does not count the same thing said by two people', () => {
    const later = said('We built the tunnel.', 'Bo').map((w) => ({ ...w, start: w.start + 4, end: w.end + 4 }))
    expect(retakesIn(project([...said('We built the tunnel.', 'Ann'), ...later]))).toEqual([])
  })

  it('compares takes of one clip only', () => {
    const transcripts = { 'a.mp4': transcript('a.mp4', said('We built the tunnel.')), 'b.mp4': transcript('b.mp4', said('We built the tunnel.')) }
    const cuts = [cut('1', 0, 4), cut('2', 0, 4, 'b.mp4')]
    expect(retakesOf(cuts, transcripts)).toEqual([])
  })

  it('does not take the same footage twice for two takes', () => {
    const { transcripts } = project(said('We built the tunnel.'))
    const cuts = [cut('1', 0, 4), cut('2', 0, 4)]
    expect(retakesOf(cuts, transcripts)).toEqual([])
  })

  it('never offers a line copied elsewhere as a retake of itself, through a chain either', () => {
    const text = 'We grew a big garden. We grew a big garden. We grew a big garden today.'
    const { transcripts } = project(said(text))
    // the last take copied to open the reel, then all three takes
    const cuts = [cut('1', 10, 16), cut('2', 0, 16)]
    const found = retakesOf(cuts, transcripts)
    expect(found.map((s) => [s.cutIndex, s.label])).toEqual([[1, 'We grew a big garden.'], [1, 'We grew a big garden.']])
    // and with the copy at the end
    expect(retakesOf([cut('1', 0, 16), cut('2', 0, 5)], transcripts).map((s) => s.cutIndex)).toEqual([0, 0])
  })

  it('compares only what is in the edit', () => {
    const { transcripts } = project(said('We built the tunnel. We built the tunnel.'))
    expect(only([cut('1', 0, 8)], transcripts)).toHaveLength(1)
    expect(only([cut('1', 0, 4)], transcripts)).toEqual([])
  })

  it('does not compare a long run of words with no sentence end', () => {
    const run = Array.from({ length: 201 }, (_, i) => `w${i}`).join(' ')
    expect(retakes(`${run}. ${run}.`)).toEqual([])
    expect(retakes(`${run.slice(0, run.lastIndexOf(' '))}. ${run}.`)).toEqual([])
  })
})

describe('a retake over several cuts', () => {
  /** Two takes of five words, one a second, with the first split in three as removing pauses would. */
  const split = () => {
    const { transcripts } = project(said('We built the big tunnel. We built the big tunnel.'))
    return { transcripts, cuts: [cut('1', 0, 2), cut('2', 2, 3), cut('3', 3, 10)] }
  }

  it('is removed from all of them', () => {
    const { cuts, transcripts } = split()
    const found = only(cuts, transcripts)
    expect(pairs(found)).toEqual([['We built the big tunnel.', 'We built the big tunnel.']])
    const after = applySuggestions(cuts, found)
    expect(times(after)).toEqual([[5, 10]])
    expect(texts(after, transcripts)).toBe('We built the big tunnel.')
  })

  it('says where each take plays', () => {
    const { cuts, transcripts } = split()
    const [{ retake }] = only(cuts, transcripts)
    expect(retake!.removed).toMatchObject({ cutIndex: 0, lastCutIndex: 2 })
    expect(retake!.removed.from).toBeCloseTo(0.05)
    expect(retake!.removed.to).toBeCloseTo(4.95)
    expect(retake!.kept).toMatchObject({ cutIndex: 2, lastCutIndex: 2 })
    expect(retake!.kept.from).toBeCloseTo(5.05)
    expect(retake!.kept.to).toBeCloseTo(9.95)
  })

  it('takes along footage between its parts that has no words', () => {
    const { transcripts } = project(timed([0, 0.4, 'we'], [0.5, 0.9, 'built'], [1.5, 1.9, 'it.'], [3, 3.4, 'we'], [3.5, 3.9, 'built'], [4, 4.4, 'it.']))
    const cuts = [cut('1', 0, 1), cut('2', 1.1, 1.3), cut('3', 1.4, 6)]
    expect(times(applySuggestions(cuts, only(cuts, transcripts)))).toEqual([[2.45, 6]])
  })

  it('finds a false start broken off by a silence, before and after the silence is removed', () => {
    const { cuts, transcripts } = project(timed([0, 0.4, 'we'], [0.5, 0.9, 'built'], [1, 1.4, 'the'], [1.5, 1.9, 'big'],
      [4, 4.4, 'we'], [4.5, 4.9, 'built'], [5, 5.4, 'the'], [5.5, 5.9, 'big'], [6, 6.4, 'tunnel']))
    const found = only(cuts, transcripts)
    expect(pairs(found)).toEqual([['we built the big', 'we built the big tunnel']])
    const tight = applySuggestions(cuts, findCleanups(cuts, transcripts, {}).filter((s) => s.kind === 'pause'))
    expect(tight).toHaveLength(2)
    expect(only(tight, transcripts).map((s) => s.name)).toEqual(found.map((s) => s.name))
  })

  it('counts words that were cut out as speech, not silence', () => {
    // 1.0 s from "built" to "the", of which "um" takes 0.4 and leaves 0.3 either side
    const { cuts, transcripts } = project(timed([0, 0.4, 'we'], [0.5, 0.9, 'built'], [1.2, 1.6, 'um'], [1.9, 2.3, 'the'], [2.4, 2.8, 'tunnel.'],
      [3, 3.4, 'we'], [3.5, 3.9, 'built'], [4, 4.4, 'the'], [4.5, 4.9, 'tunnel.']))
    const without = applySuggestions(cuts, findCleanups(cuts, transcripts, {}).filter((s) => s.kind === 'filler'))
    expect(texts(without, transcripts)).toBe('we built the tunnel. we built the tunnel.')
    expect(pairs(only(without, transcripts))).toEqual([['we built the tunnel.', 'we built the tunnel.']])
  })

  it('still ends a sentence where the word that ended it, or another voice, was cut out', () => {
    const words = timed([0, 0.4, 'we'], [0.5, 0.9, 'built'], [1, 1.4, 'it'], [1.5, 1.9, 'um.'], [2, 2.4, 'we'], [2.5, 2.9, 'built'], [3, 3.4, 'it'])
    const cuts = [cut('1', 0, 1.45), cut('2', 1.95, 4)]
    const transcripts = { 'a.mp4': transcript('a.mp4', words) }
    expect(retakesOf(cuts, transcripts)).toHaveLength(1)
    const voiced = words.map((w) => (w.text === 'um.' ? { ...w, text: 'mm', speaker: 'Bo' } : w))
    expect(retakesOf(cuts, { 'a.mp4': transcript('a.mp4', voiced) })).toHaveLength(1)
  })

  it('ends a sentence at a jump back in the clip, but carries on past a cut of another part', () => {
    const { transcripts } = project(said('we built the we built the'))
    // the second half played first: no punctuation, only the jump back divides them
    expect(retakesOf([cut('1', 3, 6), cut('2', 0, 3)], transcripts)).toHaveLength(1)
    expect(retakesOf([cut('1', 0, 3), cut('2', 3, 6)], transcripts)).toEqual([])
  })

  it('ends a sentence at another clip, also one without words', () => {
    const transcripts = { 'a.mp4': transcript('a.mp4', said('We built the we built the')), 'b.mp4': transcript('b.mp4', said('x y z')) }
    expect(retakesOf([cut('1', 0, 3), cut('2', 0, 3, 'b.mp4'), cut('3', 3, 6)], transcripts)).toHaveLength(1)
    expect(retakesOf([cut('1', 0, 3), cut('2', 8, 9, 'b.mp4'), cut('3', 3, 6)], transcripts)).toHaveLength(1)
  })

  it('keeps its name when other cuts change', () => {
    const { cuts, transcripts } = split()
    expect(only(cuts, transcripts).map((s) => s.name)).toEqual(only([cut('9', 0, 10)], transcripts).map((s) => s.name))
  })

  it('starts unticked, among the other suggestions', () => {
    const { cuts, transcripts } = split()
    expect(findCleanups(cuts, transcripts, {}).map((s) => [s.kind, startsTicked(s)])).toEqual([['retake', false]])
  })

  it('counts the whole take in the time saved', () => {
    const { cuts, transcripts } = split()
    expect(secondsSaved(cuts, only(cuts, transcripts), transcripts, {})).toBeCloseTo(5)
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
        return chosen.flatMap((s) => [s, ...(s.more ?? [])]).some((s) => s.cutIndex === w.cutIndex && middle >= s.from - 1e-6 && middle < s.to - 1e-6)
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

  it('keeps to the same rules with retakes and sentences spread over several cuts', () => {
    let seed = 11
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const lines = ['we built the tunnel.', 'um we built a tunnel.', 'we built the um tunnel', 'it was, like, dark inside.', 'it was dark', 'so so go.']
    let removedAcross = 0
    let pausesBesideRetakes = 0
    for (let round = 0; round < 300; round++) {
      let at = 0
      const words = Array.from({ length: 2 + random(6) }, () => lines[random(lines.length)].split(' '))
        .flatMap((line) => line.map((text, i) => ({ text, first: i === 0 })))
        .map(({ text, first }) => {
          const start = at + (first ? [0, 0.1, 0.9][random(3)] : [0, 0.05, 0.3, 0.3, 0.9][random(5)])
          at = start + [0.02, 0.2, 0.5][random(3)]
          return { start, end: at, text, speaker: null }
        })
      // a cut every few words, sometimes with a little left out between two
      const cuts: Cut[] = []
      let from = 0
      words.forEach((word, i) => {
        const next = words[i + 1]
        if (next && random(4) > 0) return
        const end = next ? Math.round(((word.start + word.end) / 4 + (next.start + next.end) / 4) * 100) / 100 : null
        if (end !== null && end - from <= 0.06) return
        cuts.push(cut(String(cuts.length), from, end))
        if (end !== null) from = end + (random(3) === 0 ? 0.01 : 0)
      })
      const transcripts = { 'a.mp4': transcript('a.mp4', words) }
      const all = findCleanups(cuts, transcripts, {})
      const chosen = random(5) === 0 ? all : all.filter(() => random(3) > 0)
      const after = applySuggestions(cuts, chosen)
      const covered = (list: Suggestion[]) => {
        const spans = list.flatMap((s) => [s, ...(s.more ?? [])])
        return (w: { cutIndex: number; word: Word }) => {
          const middle = (w.word.start + w.word.end) / 2
          return spans.some((s) => s.cutIndex === w.cutIndex && middle >= s.from - 1e-6 && middle < s.to - 1e-6)
        }
      }
      const before = scriptWords(cuts, transcripts)
      const shown = new Set(scriptWords(after, transcripts).map((w) => w.index))
      const removed = covered(chosen)
      expect(before.filter((w) => !removed(w) && !shown.has(w.index)), `round ${round}`).toEqual([])
      for (const piece of after) expect((piece.end ?? Infinity) - piece.start, `round ${round}`).toBeGreaterThan(MIN_CUT_SECONDS)
      expect(times(applySuggestions(cuts, [...chosen].reverse()))).toEqual(times(after))
      const { doc, errors } = parseCuts(serializeCuts({ cuts: after, trailingComments: [] }))
      expect(errors).toEqual([])
      expect(scriptWords(doc.cuts, transcripts).map((w) => w.index)).toEqual(scriptWords(after, transcripts).map((w) => w.index))
      // with every retake ticked, each kept take is still whole
      const found = all.filter((s) => s.kind === 'retake')
      const gone = covered(found)
      for (const { retake } of found) {
        const { cutIndex, lastCutIndex, from: start, to } = retake!.kept
        const kept = before.filter((w) => {
          const middle = (w.word.start + w.word.end) / 2
          return w.cutIndex >= cutIndex && w.cutIndex <= lastCutIndex && (w.cutIndex > cutIndex || middle >= start) && (w.cutIndex < lastCutIndex || middle < to)
        })
        expect(kept.filter(gone), `round ${round}`).toEqual([])
      }
      removedAcross += chosen.filter((s) => s.more).length
      // removing the pauses changes nothing about what counts as a retake
      const pauses = all.filter((s) => s.kind === 'pause')
      const tight = findCleanups(applySuggestions(cuts, pauses), transcripts, {}).filter((s) => s.kind === 'retake')
      expect(tight.map((s) => s.name), `round ${round}`).toEqual(found.map((s) => s.name))
      if (found.length > 0) pausesBesideRetakes += pauses.length
    }
    expect(removedAcross).toBeGreaterThan(50)
    expect(pausesBesideRetakes).toBeGreaterThan(50)
  })
})

describe('ticks', () => {
  it('never turn on by themselves, whatever is copied, split, deleted, moved or undone', () => {
    let seed = 5
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const lines = ['we built the tunnel.', 'um we built the the tunnel.', 'it was, like, dark inside.', 'so so so go.', 'I think I think so.']
    const seen = { copies: 0, ticked: 0, offByWords: 0, retakes: 0 }
    for (let round = 0; round < 300; round++) {
      let at = 0
      const words = Array.from({ length: 2 + random(4) }, () => lines[random(lines.length)]).join(' ').split(' ')
        .map((text) => {
          const start = at + [0, 0.05, 0.3, 0.9][random(4)]
          at = start + [0.2, 0.5][random(2)]
          return { start, end: at, text, speaker: null }
        })
      const transcripts = { 'a.mp4': transcript('a.mp4', words) }
      let cuts = [cut('0', 0, null)]
      const history: Cut[][] = []
      let ticks = NO_TICKS
      const everUnticked = new Set<string>()
      /** The suggestions the person ticked and has not unticked since, with their words. */
      const byHand = new Map<string, string[]>()
      for (let step = 0; step < 40; step++) {
        const found = findCleanups(cuts, transcripts, { 'a.mp4': at + 1 })
        const where = `round ${round}, step ${step}`
        expect(new Set(found.map((s) => s.id)).size, where).toBe(found.length)
        for (const s of found) {
          const unticked = s.words.some((word) => everUnticked.has(word))
          if (byHand.has(s.id)) expect(isTicked(ticks, s, 0), where).toBe(true)
          else if (isTicked(ticks, s, 0)) expect([startsTicked(s), unticked], `${where}: ${s.id}`).toEqual([true, false])
          if (unticked && startsTicked(s)) seen.offByWords++
          if (s.kind === 'retake') seen.retakes++
        }
        const script = scriptWords(cuts, transcripts)
        const some = () => {
          const from = random(script.length)
          return script.slice(from, from + 1 + random(5))
        }
        const index = random(cuts.length)
        const action = random(9)
        if (action < 3 && found.length > 0) {
          const s = found[random(found.length)]
          const on = !isTicked(ticks, s, 0)
          ticks = setTick(ticks, s, on, 0)
          if (on) {
            byHand.set(s.id, s.words)
            seen.ticked++
          } else {
            s.words.forEach((word) => everUnticked.add(word))
            for (const [id, held] of byHand) if (held.some((word) => s.words.includes(word))) byHand.delete(id)
          }
          continue
        }
        if (action === 3 && history.length > 0) {
          cuts = history.pop()!
          continue
        }
        let next = cuts
        try {
          if (action === 4 && script.length > 0) next = removeWords(cuts, some(), transcripts)
          else if ((action === 5 || action === 6) && script.length > 0) {
            const chosen = some()
            const pieces = takeWords(cuts, chosen, transcripts)
            const before = script[random(script.length)]
            const without = action === 6 ? removeWords(cuts, chosen, transcripts) : cuts
            next = insertCuts(without, pieces, random(3) === 0 ? null : before, transcripts)
            if (action === 5) seen.copies++
          } else if (action === 7 && cuts.length > 0) {
            const [start, end] = [cuts[index].start, cuts[index].end ?? at]
            next = random(2) ? splitCut(cuts, index, Math.round((start + end) * 50) / 100, at + 1)
              : cuts.map((c, i) => (i === index ? trimCut(c, random(2) ? { start: start + 0.4 } : { end: end - 0.4 }, at + 1) : c))
          } else if (action === 8 && cuts.length > 0) {
            next = [duplicateCut, removeCut, (list: Cut[], i: number) => moveCut(list, i, random(list.length))][random(3)](cuts, index)
          }
        } catch (error) {
          if (!(error instanceof RangeError)) throw error
        }
        if (next === cuts || next.length > 12) continue
        history.push(cuts)
        cuts = next
      }
    }
    for (const [what, count] of Object.entries(seen)) expect(count, what).toBeGreaterThan(100)
  })
})
