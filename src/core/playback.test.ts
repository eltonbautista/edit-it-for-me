import { editTime, editWords, locate, wordAt } from './playback'
import type { ScriptWord } from './script'
import type { Cut } from './types'

const cut = (file: string, start: number, end: number | null, id = `${file}${start}`): Cut => ({ id, file, start, end })
const durations = { 'a.mp4': 10, 'b.mp4': 8 }
/** 2 s of a, then b from 3 s to its end (5 s), then the same 2 s of a again. */
const cuts = [cut('a.mp4', 1, 3, 'x'), cut('b.mp4', 3, null, 'y'), cut('a.mp4', 1, 3, 'z')]

describe('locate and editTime', () => {
  it('are inverses inside every cut, footage used twice included', () => {
    for (const at of [0, 0.5, 1.999, 2, 4.2, 6.999, 7, 8.5]) {
      const spot = locate(cuts, durations, at)!
      expect(editTime(cuts, durations, spot.cutIndex, spot.time)).toBeCloseTo(at)
    }
    expect(locate(cuts, durations, 7.5)).toEqual({ cutIndex: 2, time: 1.5 })
  })

  it('give the edge between two cuts to the later one', () => {
    expect(locate(cuts, durations, 2)).toEqual({ cutIndex: 1, time: 3 })
    expect(editTime(cuts, durations, 0, 3)).toBe(2)
    expect(editTime(cuts, durations, 1, 3)).toBe(2)
  })

  it('give null at and past the end, before the start and for an empty edit', () => {
    expect(locate(cuts, durations, 9)).toBeNull()
    expect(locate(cuts, durations, 100)).toBeNull()
    expect(locate(cuts, durations, -1)).toBeNull()
    expect(locate([], durations, 0)).toBeNull()
  })

  it('hold a time outside a cut to the cut, and past the last cut to the total', () => {
    expect(editTime(cuts, durations, 0, 0)).toBe(0)
    expect(editTime(cuts, durations, 0, 9)).toBe(2)
    expect(editTime(cuts, durations, 3, 0)).toBe(9)
  })

  it('stop a cut at its clip’s end, and skip one that starts past it', () => {
    const long = [cut('b.mp4', 6, 20), cut('b.mp4', 9, 12), cut('a.mp4', 0, 1)]
    expect(locate(long, durations, 2)).toEqual({ cutIndex: 2, time: 0 })
  })

  it('still tell apart the cuts after one whose length is not known yet', () => {
    const open = [cut('new.mp4', 0, null), cut('a.mp4', 4, 5)]
    const at = editTime(open, durations, 1, 4.5)
    expect(locate(open, durations, at)).toEqual({ cutIndex: 1, time: expect.closeTo(4.5) })
    expect(locate(open, durations, 30)).toEqual({ cutIndex: 0, time: 30 })
  })
})

const word = (cutIndex: number, file: string, start: number, end: number, text: string): ScriptWord => ({
  key: `${cutIndex}:${start}`, cutIndex, file, index: 0, word: { start, end, text, speaker: null },
})

/** The cases of reel_words in assets/script/tests/test_captions.py: preview and render must caption the same words. */
describe('editWords', () => {
  it('times words from the start of the edit, clipped to their cut', () => {
    const got = editWords([word(0, 'a.mp4', 0.8, 1.4, 'mostly')], [cut('a.mp4', 1, 2)], durations)
    expect(got).toEqual([{ key: '0:0.8', start: 0, end: expect.closeTo(0.4), text: 'mostly' }])
  })

  it('follows the order of the edit, not of the clips', () => {
    const order = [cut('a.mp4', 1, 2), cut('b.mp4', 0, 1), cut('a.mp4', 0, 1)]
    const got = editWords([word(0, 'a.mp4', 1, 1.5, 'second'), word(1, 'b.mp4', 0, 0.5, 'other'), word(2, 'a.mp4', 0, 0.5, 'first')], order, durations)
    expect(got.map((w) => [w.text, w.start])).toEqual([['second', 0], ['other', 1], ['first', 2]])
  })

  it('gives a corrected word as typed, on one line, and drops an emptied one', () => {
    const got = editWords([word(0, 'a.mp4', 0, 0.5, '  '), word(0, 'a.mp4', 0.6, 1, 'New\nYork\u0000')], [cut('a.mp4', 0, 1)], durations)
    expect(got.map((w) => w.text)).toEqual(['New York'])
  })

  it('keeps who says each word, for the captions to break at', () => {
    const said = word(0, 'a.mp4', 0, 0.5, 'hi')
    const got = editWords([{ ...said, word: { ...said.word, speaker: 'Jane' } }], [cut('a.mp4', 0, 1)], durations)
    expect(got[0].speaker).toBe('Jane')
  })

  it('counts the time of a clip without words', () => {
    const got = editWords([word(1, 'a.mp4', 0, 0.5, 'hi')], [cut('b.mp4', 0, 1), cut('a.mp4', 0, 1)], durations)
    expect(got[0].start).toBe(1)
  })

  it('finds the word being said, and none in a pause', () => {
    const words = editWords([word(0, 'a.mp4', 0, 0.5, 'one'), word(0, 'a.mp4', 1, 1.5, 'two')], [cut('a.mp4', 0, 2)], durations)
    expect(wordAt(words, 0.2)?.text).toBe('one')
    expect(wordAt(words, 0.7)).toBeUndefined()
    expect(wordAt(words, 1)?.text).toBe('two')
    expect(wordAt(words, 1.9)).toBeUndefined()
  })
})

it.each(['__proto__', 'constructor', 'toString'])('treats a clip named %s like any other not measured yet', (name) => {
  const cuts: Cut[] = [{ id: '1', file: name, start: 0, end: 1 }, { id: '2', file: 'a.mp4', start: 0, end: 5 }]
  expect(editTime(cuts, {}, cuts.length, 0)).toBe(6)
  expect(locate(cuts, {}, 3)).toEqual({ cutIndex: 1, time: 2 })
})
