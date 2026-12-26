import { describe, expect, it } from 'vitest'
import { parseCuts, serializeCuts } from './cutsFile'
import {
  cleanText, correctWord, findWords, hiddenAtEdges, hiddenBetween, insertCuts, keepComments, paragraphs, removeWords,
  renameSpeaker, restoreAfter, restoreEdge, scriptWords, setSpeaker, takeWords,
} from './script'
import type { ScriptWord, Transcripts } from './script'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Transcript, Word } from './types'

function transcript(clip: string, words: Word[]): Transcript {
  return { version: 1, clip, size: 1, language: 'en', words, peaks: [] }
}

/** Words from [start, end] pairs, called w0, w1... */
function timed(...times: [number, number][]): Word[] {
  return times.map(([start, end], i) => ({ start, end, text: `w${i}`, speaker: null }))
}

/** `count` words a second apart: word i is said from i + 0.2 to i + 0.8, so the gaps are centred on whole seconds. */
function steady(count: number): Word[] {
  return timed(...Array.from({ length: count }, (_, i): [number, number] => [i + 0.2, i + 0.8]))
}

const A: Transcripts = { 'a.mp4': transcript('a.mp4', steady(10)) }

const cut = (id: string, start: number, end: number | null, file = 'a.mp4'): Cut => ({ id, file, start, end })
const texts = (cuts: Cut[], transcripts = A) => scriptWords(cuts, transcripts).map((w) => w.word.text)
const times = (cuts: Cut[]) => cuts.map((c) => [c.start, c.end])

/** The script words of these transcript indices, from the cut `id` (any cut when left out). */
function pick(cuts: Cut[], indices: number[], id?: string, transcripts = A): ScriptWord[] {
  return scriptWords(cuts, transcripts).filter(
    (w) => indices.includes(w.index) && (id === undefined || cuts[w.cutIndex].id === id),
  )
}

const without = (cuts: Cut[], indices: number[], transcripts = A) =>
  removeWords(cuts, pick(cuts, indices, undefined, transcripts), transcripts)

/** The removed words offered between this cut and the next. */
const hiddenAfter = (cuts: Cut[], cutIndex: number, transcripts: Transcripts) =>
  hiddenBetween(cuts, transcripts).find((h) => h.cutIndex === cutIndex)?.words ?? []

/** Saves and reads back, as the app does with its own file. */
function reload(cuts: Cut[]): Cut[] {
  const { doc, errors } = parseCuts(serializeCuts({ cuts, trailingComments: [] }))
  expect(errors).toEqual([])
  return doc.cuts
}

describe('scriptWords', () => {
  it('shows the words whose midpoint is inside a cut, in cut order', () => {
    const cuts = [cut('1', 4, 6), cut('2', 0, 1.5)]
    expect(texts(cuts)).toEqual(['w4', 'w5', 'w0'])
    expect(scriptWords(cuts, A)[0]).toMatchObject({ key: '1:4', cutIndex: 0, file: 'a.mp4', index: 4 })
  })

  it('counts a midpoint on a cut edge for the cut that starts there', () => {
    expect(texts([cut('1', 0, 1.5)])).toEqual(['w0'])
    expect(texts([cut('2', 1.5, 3)])).toEqual(['w1', 'w2'])
  })

  it('finds a transcript however cuts.txt wrote the clip', () => {
    expect(texts([cut('1', 0, 1, './a.mp4')])).toEqual(['w0'])
  })

  it('shows every word from the start of an open-ended cut', () => {
    expect(texts([cut('1', 8, null)])).toEqual(['w8', 'w9'])
  })

  it('gives no words for a clip without a transcript', () => {
    expect(texts([cut('1', 0, 5, 'b.mp4'), cut('2', 0, 5, '../a.mp4')])).toEqual([])
  })
})

describe('paragraphs', () => {
  const say = (words: Word[], cuts: Cut[] = [cut('1', 0, null)]) =>
    paragraphs(scriptWords(cuts, { 'a.mp4': transcript('a.mp4', words) })).map((p) => p.words.length)

  it('ends at a new speaker', () => {
    const words = steady(4).map((w, i) => ({ ...w, speaker: i < 3 ? 'Ann' : 'Bo' }))
    const found = paragraphs(scriptWords([cut('1', 0, null)], { 'a.mp4': transcript('a.mp4', words) }))
    expect(found.map((p) => [p.id, p.speaker, p.words.length])).toEqual([['1:0', 'Ann', 3], ['1:3', 'Bo', 1]])
  })

  it('ends where the clip changes, but not between two cuts of one clip', () => {
    const both: Transcripts = { ...A, 'b.mp4': transcript('b.mp4', steady(3)) }
    const cuts = [cut('1', 0, 2), cut('2', 5, 7), cut('3', 0, 2, 'b.mp4')]
    expect(paragraphs(scriptWords(cuts, both)).map((p) => p.words.length)).toEqual([4, 2])
  })

  it('ends at a pause over 1.2 s', () => {
    expect(say(timed([0, 1], [2.2, 3], [4.3, 5]))).toEqual([2, 1])
  })

  it('ends a long paragraph at the next end of a sentence', () => {
    const words = steady(100).map((w, i) => (i === 50 || i === 84 ? { ...w, text: 'end.' } : w))
    expect(say(words)).toEqual([85, 15])
  })
})

describe('removeWords', () => {
  const whole = [cut('1', 0, 10)]

  it('splits a cut in the middle of the gaps around a word', () => {
    const edited = without(whole, [4])
    expect(times(edited)).toEqual([[0, 4], [5, 10]])
    expect(edited[0].id).toBe('1')
    expect(edited[1].id).not.toBe('1')
    expect(texts(edited)).toEqual(['w0', 'w1', 'w2', 'w3', 'w5', 'w6', 'w7', 'w8', 'w9'])
  })

  it('removes words across two cuts', () => {
    const edited = without([cut('1', 0, 5), cut('2', 5, 10)], [3, 4, 5])
    expect(times(edited)).toEqual([[0, 3], [6, 10]])
  })

  it("removes a cut's first and last words with the footage before and after them", () => {
    expect(times(without(whole, [0, 9]))).toEqual([[1, 9]])
  })

  it('removes the cut when all its words go', () => {
    expect(without(whole, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual([])
  })

  it('changes only the chosen copy of a clip used twice', () => {
    const twice = [cut('1', 0, 3), cut('2', 0, 3)]
    const edited = removeWords(twice, pick(twice, [1], '2'), A)
    expect(edited[0]).toBe(twice[0])
    expect(times(edited)).toEqual([[0, 3], [0, 1], [2, 3]])
  })

  it('leaves a clip without a transcript alone', () => {
    const cuts = [cut('1', 0, 5, 'b.mp4'), cut('2', 0, 3)]
    const edited = without(cuts, [0])
    expect(edited[0]).toBe(cuts[0])
  })

  it('keeps an open end after a deletion in the middle', () => {
    expect(times(without([cut('1', 0, null)], [4]))).toEqual([[0, 4], [5, null]])
  })

  it('closes an open end when the last words go', () => {
    expect(times(without([cut('1', 0, null)], [8, 9]))).toEqual([[0, 8]])
  })

  it('keeps the comment and the id once, on the first piece that is left', () => {
    const { doc } = parseCuts('# the intro\na.mp4 0 10\n')
    expect(serializeCuts({ ...doc, cuts: without(doc.cuts, [4]) })).toBe(
      '# the intro\na.mp4 0:00.00 0:04.00\na.mp4 0:05.00 0:10.00\n',
    )
    const headless = without(doc.cuts, [0, 4])
    expect(headless.map((c) => c.note)).toEqual(['the intro', undefined])
    expect(headless[0].id).toBe(doc.cuts[0].id)
  })

  it('cuts between words that touch', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([0, 1], [1, 2], [2, 3])) }
    const edited = without([cut('1', 0, 3)], [1], t)
    expect(times(edited)).toEqual([[0, 1], [2, 3]])
    expect(texts(edited, t)).toEqual(['w0', 'w2'])
  })

  it('cuts in the middle of an overlap', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([0, 1.1], [0.9, 2], [1.9, 3])) }
    const edited = without([cut('1', 0, 3)], [1], t)
    expect(times(edited)).toEqual([[0, 1], [1.95, 3]])
    expect(texts(edited, t)).toEqual(['w0', 'w2'])
  })

  it('separates words whose overlap puts the gap on the wrong side of a midpoint', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([0, 4], [1, 2.2], [4, 5])) }
    for (const i of [0, 1, 2]) {
      const edited = reload(without([cut('1', 0, 5)], [i], t))
      expect(texts(edited, t).sort()).toEqual(['w0', 'w1', 'w2'].filter((w) => w !== `w${i}`))
    }
  })

  it('removes or keeps a word of no length on its own', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([0, 1], [1, 1], [1, 2])) }
    for (const gone of [[1], [0, 2], [0], [2]]) {
      const edited = reload(without([cut('1', 0, 2)], gone, t))
      expect(texts(edited, t)).toEqual(['w0', 'w1', 'w2'].filter((_, i) => !gone.includes(i)))
      for (const c of edited) expect(c.end! - c.start).toBeGreaterThan(MIN_CUT_SECONDS)
    }
  })

  it('keeps words that no time in cuts.txt can tell apart, unless all of them go', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([0, 1], [2, 2], [2, 2], [3, 4])) }
    const cuts = [cut('1', 0, 4)]
    expect(texts(without(cuts, [1], t), t)).toEqual(['w0', 'w1', 'w2', 'w3'])
    expect(texts(without(cuts, [1, 2], t), t)).toEqual(['w0', 'w3'])
  })

  it('shows the same words after a save and reload when the old times were finer than the file', () => {
    const t = { 'a.mp4': transcript('a.mp4', timed([1, 1.004], [1.018, 1.022], [3, 4], [5, 6])) }
    const edited = without([cut('1', 1.0049, 5.5049)], [2], t)
    expect(texts(reload(edited), t)).toEqual(texts(edited, t))
    expect(texts(edited, t)).toEqual(['w1', 'w3'])
  })
})

describe('moving words', () => {
  const length = (cuts: Cut[]) => cuts.reduce((sum, c) => sum + c.end! - c.start, 0)

  it('moves a sentence without changing the total length', () => {
    const cuts = [cut('1', 0, 10)]
    const chosen = pick(cuts, [6, 7, 8])
    const pieces = takeWords(cuts, chosen, A)
    expect(times(pieces)).toEqual([[6, 9]])
    const rest = removeWords(cuts, chosen, A)
    const moved = insertCuts(rest, pieces, pick(cuts, [2])[0], A)
    expect(texts(reload(moved))).toEqual(['w0', 'w1', 'w6', 'w7', 'w8', 'w2', 'w3', 'w4', 'w5', 'w9'])
    expect(Math.abs(length(moved) - 10)).toBeLessThanOrEqual(0.01)
  })

  it('finds the word it goes before after the removal has split its cut', () => {
    const twice = [cut('1', 0, 10), cut('2', 0, 10)]
    const chosen = pick(twice, [1], '2')
    const moved = insertCuts(removeWords(twice, chosen, A), takeWords(twice, chosen, A), pick(twice, [5], '2')[0], A)
    expect(texts(moved).slice(10)).toEqual(['w0', 'w2', 'w3', 'w4', 'w1', 'w5', 'w6', 'w7', 'w8', 'w9'])
  })

  it('takes a whole cut with its comment, under a new id', () => {
    const cuts = [{ ...cut('1', 0, 3), note: 'hook' }]
    const [piece] = takeWords(cuts, scriptWords(cuts, A), A)
    expect(piece).toMatchObject({ start: 0, end: 3, note: 'hook' })
    expect(piece.id).not.toBe('1')
  })

  it('takes only the footage, not the comment, from part of a cut', () => {
    const cuts = [{ ...cut('1', 0, 3), note: 'hook' }]
    expect(takeWords(cuts, pick(cuts, [1]), A)[0].note).toBeUndefined()
  })

  it('pastes at the end, or before the first word of a cut without splitting it, with new ids every time', () => {
    const cuts = [cut('1', 0, 3), cut('2', 5, 7)]
    const pieces = takeWords(cuts, pick(cuts, [0]), A)
    const once = insertCuts(cuts, pieces, null, A)
    const twice = insertCuts(once, pieces, pick(cuts, [5])[0], A)
    expect(times(twice)).toEqual([[0, 3], [0, 1], [5, 7], [0, 1]])
    expect(new Set(twice.map((c) => c.id)).size).toBe(4)
  })

  it('refuses to paste before a word that is gone', () => {
    const cuts = [cut('1', 0, 3)]
    const [word] = pick(cuts, [1])
    expect(() => insertCuts(without(cuts, [1]), [], word, A)).toThrow(RangeError)
    // even when another copy of the clip still says it
    const twice = [...cuts, cut('2', 0, 3)]
    expect(() => insertCuts(removeWords(twice, [word], A), [], word, A)).toThrow(RangeError)
  })
})

describe('hidden words', () => {
  it('lists the removed words and restoring gives back the original cuts', () => {
    const { doc } = parseCuts('# the intro\na.mp4 0 10\n')
    const edited = without(doc.cuts, [4, 5])
    expect(hiddenAfter(edited, 0, A).map((w) => w.text)).toEqual(['w4', 'w5'])
    const restored = restoreAfter(edited, 0, A)
    expect(restored).toEqual(doc.cuts)
    expect(serializeCuts({ ...doc, cuts: restored })).toBe('# the intro\na.mp4 0 10\n')
  })

  it('restores up to an open end', () => {
    const cuts = [cut('1', 0, null)]
    expect(restoreAfter(without(cuts, [4]), 0, A)).toEqual(cuts)
  })

  it('keeps the comments of both cuts it joins', () => {
    const cuts = [{ ...cut('1', 0, 3), note: 'one' }, { ...cut('2', 4, 6), note: 'two' }]
    expect(restoreAfter(cuts, 0, A)).toEqual([{ ...cut('1', 0, 6), note: 'one\ntwo' }])
  })

  it('has nothing to restore unless the next cut is later in the same clip', () => {
    for (const next of [cut('2', 0, 1), cut('2', 5, 6, 'b.mp4')]) {
      const cuts = [cut('1', 2, 4), next]
      expect(hiddenAfter(cuts, 0, A)).toEqual([])
      expect(() => restoreAfter(cuts, 0, A)).toThrow(RangeError)
    }
    expect(hiddenAfter([cut('1', 2, 4)], 0, A)).toEqual([])
    expect(() => restoreAfter([cut('1', 2, 4)], 0, A)).toThrow(RangeError)
  })
})

/** The edit after the words `indices` are cut and pasted at its end. */
function moved(cuts: Cut[], indices: number[]) {
  const pieces = takeWords(cuts, pick(cuts, indices), A)
  return insertCuts(without(cuts, indices), pieces, null, A)
}

describe('words that moved', () => {
  it('are not offered again where they came from', () => {
    const cuts = moved([cut('1', 0, 5)], [1])
    expect(texts(cuts)).toEqual(['w0', 'w2', 'w3', 'w4', 'w1'])
    expect(hiddenBetween(cuts, A)).toEqual([])
    expect(() => restoreAfter(cuts, 0, A)).toThrow(RangeError)
  })

  it.each([
    ['both sides of a moved word', [2, 3, 4], [3]],
    ['between two moved words', [2, 3, 4], [2, 4]],
    ['before a moved word', [2, 3], [3]],
    ['after a moved word', [2, 3], [2]],
  ])('leave only the others to restore, %s', (_, removed, away) => {
    // cut away `removed`, but have `away` play at the end of the edit
    const all = [cut('1', 0, 10)]
    const elsewhere = takeWords(all, pick(all, away), A)
    const cuts = [...without(all, removed), ...elsewhere]
    const free = removed.filter((i) => !away.includes(i)).map((i) => `w${i}`)
    expect(hiddenAfter(cuts, 0, A).map((w) => w.text)).toEqual(free)
    const restored = restoreAfter(cuts, 0, A)
    const expected = texts(all).filter((_, i) => !away.includes(i)).concat(away.map((i) => `w${i}`))
    expect(texts(restored)).toEqual(expected)
    expect(texts(reload(restored))).toEqual(expected)
    expect(hiddenBetween(restored, A)).toEqual([])
  })

  it('are left alone by a restore at an edge', () => {
    const cuts = moved([cut('1', 0, 5)], [0])
    expect(offers(cuts).filter(([i, side]) => i === 0 && side === 'before')).toEqual([])
  })
})

describe('keepComments', () => {
  const src = '# Reel plan\n\n# the hook\na.mp4 0 2\n\n# next\na.mp4 3 5\n'
  const saved = (doc: ReturnType<typeof parseCuts>['doc'], cuts: Cut[]) => serializeCuts({ ...doc, cuts })

  it("moves a removed first cut's comments to the cut that is now first", () => {
    const { doc } = parseCuts(src)
    const after = keepComments(doc.cuts, without(doc.cuts, [0, 1]))
    expect(saved(doc, after)).toBe('# Reel plan\n\n# the hook\n\n# next\na.mp4 3 5\n')
    expect(parseCuts(saved(doc, after)).doc.cuts[0].note).toBe('Reel plan\nthe hook\nnext')
  })

  it('leaves the list alone while the first cut is there, or when nothing is left', () => {
    const { doc } = parseCuts(src)
    const trimmed = without(doc.cuts, [0])
    expect(keepComments(doc.cuts, trimmed)).toBe(trimmed)
    expect(keepComments(doc.cuts, [])).toEqual([])
  })
})

const offers = (cuts: Cut[], transcripts = A) =>
  hiddenAtEdges(cuts, transcripts).map((e) => [e.cutIndex, e.side, e.words.map((w) => w.text).join(' ')])

describe('words removed at the edges', () => {
  it('offers what was removed before the first cut and after the last, and restores it', () => {
    const edited = without([cut('1', 0, 10)], [0, 1, 8, 9])
    expect(offers(edited)).toEqual([[0, 'before', 'w0 w1'], [0, 'after', 'w8 w9']])
    const head = restoreEdge(edited, 0, 'before', A)
    expect(texts(reload(head))).toEqual(['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'])
    // the first word begins at 0.2, so the cut starts just before it
    expect(head[0].start).toBe(0)
    expect(head[0].id).toBe('1')
    // the last word ends at 9.8: a tail is left after it
    expect(restoreEdge(edited, 0, 'after', A)[0].end).toBe(10.1)
  })

  it("does not put a restored end past the clip's length", () => {
    expect(restoreEdge([cut('1', 0, 9)], 0, 'after', A, 10)[0].end).toBe(10)
  })

  it('offers them at both ends of each run of one clip', () => {
    const t: Transcripts = { ...A, 'b.mp4': transcript('b.mp4', steady(3)) }
    const cuts = [cut('1', 2, 4), cut('2', 5, 6), cut('3', 0, 2, 'b.mp4')]
    expect(offers(cuts, t)).toEqual([[0, 'before', 'w0 w1'], [1, 'after', 'w6 w7 w8 w9'], [2, 'after', 'w2']])
  })

  it('stops at a word that already plays elsewhere in the edit', () => {
    const cuts = [cut('1', 5, 7), cut('2', 1, 3)]
    expect(offers(cuts)).toEqual([
      [0, 'before', 'w3 w4'], [0, 'after', 'w7 w8 w9'], [1, 'before', 'w0'], [1, 'after', 'w3 w4'],
    ])
    const restored = restoreEdge(cuts, 0, 'before', A)
    expect(times(restored)).toEqual([[3, 7], [1, 3]])
    // having been brought back once, they are no longer offered anywhere else
    expect(offers(restored)).toEqual([[0, 'after', 'w7 w8 w9'], [1, 'before', 'w0']])
  })

  it('offers nothing next to a cut with no words, after an open end, or without a transcript', () => {
    expect(offers([cut('1', 0, 0.1)])).toEqual([])
    expect(offers([cut('1', 0, null)])).toEqual([])
    expect(offers([cut('1', 2, 4, 'b.mp4')])).toEqual([])
    expect(() => restoreEdge([cut('1', 0, null)], 0, 'after', A)).toThrow(RangeError)
  })
})

describe('cleanText', () => {
  it('turns line breaks and runs of space into one space, drops control characters and cuts long text', () => {
    expect(cleanText('  New\r\n York\u0007 ', 80)).toBe('New York')
    expect(cleanText('x'.repeat(100), 80)).toHaveLength(80)
    // half of an emoji at the limit is dropped, not saved
    expect(cleanText('abc\u{1F600}', 4)).toBe('abc')
    expect(cleanText(' \n ', 80)).toBe('')
  })
})

describe('corrections', () => {
  const words = steady(4).map((w, i) => ({ ...w, speaker: i < 2 ? 'Ann' : null }))
  const t = transcript('a.mp4', words)
  const speakers = (changed: Transcript) => changed.words.map((w) => w.speaker)

  it("corrects one word's text, keeping its times and every other word", () => {
    const changed = correctWord(t, 1, ' Kampot\n')
    expect(changed.words[1]).toEqual({ ...words[1], text: 'Kampot' })
    expect(changed.words[0]).toBe(words[0])
    expect(changed.words).not.toBe(t.words)
    expect(changed.words[1]).not.toBe(words[1])
  })

  it('gives back the same transcript for empty or unchanged text, or a word that is not there', () => {
    expect(correctWord(t, 1, '  ')).toBe(t)
    expect(correctWord(t, 1, 'w1')).toBe(t)
    expect(correctWord(t, 9, 'x')).toBe(t)
  })

  it('renames a speaker on all their words, and can name the unnamed', () => {
    expect(speakers(renameSpeaker(t, 'Ann', 'Anne'))).toEqual(['Anne', 'Anne', null, null])
    expect(speakers(renameSpeaker(t, null, 'Bo'))).toEqual(['Ann', 'Ann', 'Bo', 'Bo'])
    expect(renameSpeaker(t, 'Zed', 'x')).toBe(t)
    expect(renameSpeaker(t, 'Ann', ' ')).toBe(t)
  })

  it('sets the speaker of just the chosen words', () => {
    expect(speakers(setSpeaker(t, [1, 2], 'Bo'))).toEqual(['Ann', 'Bo', 'Bo', null])
    expect(setSpeaker(t, [0], 'Ann')).toBe(t)
    expect(setSpeaker(t, [0], '')).toBe(t)
  })
})

describe('findWords', () => {
  const say = (text: string) => {
    const spoken = text.split('|').map((each, i) => ({ start: i + 0.2, end: i + 0.8, text: each, speaker: null }))
    const t = { 'a.mp4': transcript('a.mp4', spoken) }
    return (cuts: Cut[], query: string) => findWords(scriptWords(cuts, t), query).map((m) => m.map((w) => w.index))
  }
  const whole = [cut('1', 0, null)]

  it('ignores case and punctuation, in the script and in what is typed', () => {
    const find = say('Well,|"Don\u2019t."|stop')
    expect(find(whole, 'well')).toEqual([[0]])
    expect(find(whole, 'DONT!')).toEqual([[1]])
    expect(find(whole, "don't stop")).toEqual([[1, 2]])
  })

  it('matches from the start of a word, so it finds as you type', () => {
    const find = say('the|other|theory')
    expect(find(whole, 'the')).toEqual([[0], [2]])
  })

  it('matches a phrase that runs across cuts, and words a correction put together', () => {
    const find = say('we|went|to|New York|City')
    expect(find([cut('1', 0, 2), cut('2', 3, 5)], 'went new york city')).toEqual([[1, 3, 4]])
    expect(find(whole, 'york ci')).toEqual([[3, 4]])
  })

  it('finds every time it is said, without overlapping, and nothing for an empty query', () => {
    const find = say('no|no|no|—|yes')
    expect(find(whole, 'no no')).toEqual([[0, 1]])
    expect(find(whole, 'no')).toEqual([[0], [1], [2]])
    expect(find(whole, 'no yes')).toEqual([[2, 4]])
    expect(find(whole, ' ,. ')).toEqual([])
  })
})

/** A small seeded generator, so a failure repeats. */
function random(seed: number) {
  return () => {
    seed = (seed * 48271) % 2147483647
    return seed / 2147483647
  }
}

/** Words whose midpoints are at least 0.07 s apart, some touching, overlapping or of no length. */
function jumble(count: number, next: () => number): Word[] {
  let mid = 0.5
  return Array.from({ length: count }, (_, i) => {
    mid += 0.07 + next() * next()
    const half = next() < 0.1 ? 0 : next() * 0.3
    const round = (s: number) => Math.round(s * 1000) / 1000
    return { start: round(mid - half), end: round(mid + half), text: `w${i}`, speaker: null }
  })
}

it('shows exactly the expected words through many random deletes, moves and restores', () => {
  let edgeRestores = 0
  const next = random(7)
  const below = (n: number) => Math.floor(next() * n)
  let steps = 0
  for (let round = 0; round < 20; round++) {
    const t: Transcripts = { 'a.mp4': transcript('a.mp4', jumble(60, next)), 'b.mp4': transcript('b.mp4', jumble(20, next)) }
    let cuts = [cut('1', 0, 9), cut('2', 9, null), cut('3', 0, null, 'b.mp4')]
    const shown = (list: Cut[]) => scriptWords(list, t).map((w) => `${w.file[0]}${w.index}`)
    let expected = shown(cuts)
    for (let step = 0; step < 30; step++, steps++) {
      const words = scriptWords(cuts, t)
      if (words.length < 5) break
      const from = below(words.length)
      const chosen = words.slice(from, from + 1 + below(6))
      const others = words.filter((w) => !chosen.includes(w))
      const restorable = cuts.flatMap((_, i) => (hiddenAfter(cuts, i, t).length > 0 ? [i] : []))
      const action = next()
      const edges = hiddenAtEdges(cuts, t)
      if (next() < 0.25 && edges.length > 0) {
        const { cutIndex, side, words: hidden } = edges[below(edges.length)]
        const back = hidden.map((w) => `${cuts[cutIndex].file[0]}${w.text.slice(1)}`)
        // nothing offered plays already
        expect(back.filter((w) => expected.includes(w))).toEqual([])
        const at = words.filter((w) => (side === 'before' ? w.cutIndex < cutIndex : w.cutIndex <= cutIndex)).length
        expected.splice(at, 0, ...back)
        cuts = restoreEdge(cuts, cutIndex, side, t)
        edgeRestores++
      } else if (action < 0.3 && restorable.length > 0) {
        const at = restorable[below(restorable.length)]
        const back = hiddenAfter(cuts, at, t).map((w) => `${cuts[at].file[0]}${w.text.slice(1)}`)
        expected.splice(words.filter((w) => w.cutIndex <= at).length, 0, ...back)
        cuts = restoreAfter(cuts, at, t)
      } else {
        const taken = expected.splice(from, chosen.length)
        const rest = removeWords(cuts, chosen, t)
        if (action < 0.6) cuts = rest
        else {
          const to = below(others.length + 1)
          cuts = insertCuts(rest, takeWords(cuts, chosen, t), others[to] ?? null, t)
          expected.splice(to, 0, ...taken)
        }
      }
      expect(shown(cuts), `round ${round} step ${step}`).toEqual(expected)
      for (const c of cuts) if (c.end !== null) expect(c.end - c.start).toBeGreaterThan(MIN_CUT_SECONDS)
      expect(shown(reload(cuts)), `reload, round ${round} step ${step}`).toEqual(expected)
    }
  }
  expect(steps).toBeGreaterThan(300)
  expect(edgeRestores).toBeGreaterThan(30)
})

it('10,000 words in 500 cuts: scriptWords + removeWords under 50 ms', () => {
  const t = { 'a.mp4': transcript('a.mp4', steady(10_000)) }
  const cuts = Array.from({ length: 500 }, (_, i) => cut(String(i), i * 20, (i + 1) * 20))
  const chosen = scriptWords(cuts, t).filter((_, i) => i % 7 === 0)
  const runs = Array.from({ length: 5 }, () => {
    const began = performance.now()
    scriptWords(cuts, t)
    removeWords(cuts, chosen, t)
    return performance.now() - began
  })
  const median = runs.sort((a, b) => a - b)[2]
  console.log(`scriptWords + removeWords: ${median.toFixed(1)} ms`)
  expect(median).toBeLessThan(50)
})

it('does not offer at an edge a word no cut can tell from one that plays', () => {
  // w0 and w1 have their middles within one hundredth, and only w0 plays
  const t = { 'a.mp4': transcript('a.mp4', timed([1.001, 1.003], [1.004, 1.006], [3, 3.4])) }
  const cuts = [cut('1', 2, 4), cut('2', 0, 1.0025)]
  expect(texts(cuts, t)).toEqual(['w2', 'w0'])
  expect(offers(cuts, t).filter(([i]) => i === 0)).toEqual([])
})

describe('findWords in a language written without spaces', () => {
  const words = ['今日は', '良い', '天気', 'です。', 'iPhone', '良い'].map((text, i): ScriptWord =>
    ({ key: `1:${i}`, file: 'a.mp4', cutIndex: 0, index: i, word: { start: i, end: i + 0.5, text, speaker: null } }))
  const found = (query: string) => findWords(words, query).map((match) => match.map((w) => w.word.text))

  it('finds a phrase over several words, typed with or without spaces', () => {
    expect(found('良い天気')).toEqual([['良い', '天気']])
    expect(found('良い 天気で')).toEqual([['良い', '天気', 'です。']])
    expect(found('iphone良')).toEqual([])
    expect(found('iphone 良い')).toEqual([['iPhone', '良い']])
  })

  it('still starts a match only where a word starts', () => {
    expect(found('天気')).toEqual([['天気']])
    expect(found('日は')).toEqual([])
  })
})
