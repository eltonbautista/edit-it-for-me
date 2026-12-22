import { groupWords, wrap } from './captions'
import type { TimedWord } from './playback'

/** The cases of assets/script/tests/test_captions.py: preview and render must group the same way. */
const w = (text: string, start: number, end: number): TimedWord => ({ key: `${start}`, text, start, end })
const shown = (words: TimedWord[]) => groupWords(words).map((c) => [c.text, c.start, c.end])

describe('groupWords', () => {
  it('starts a new caption after a pause', () => {
    expect(shown([w('hello', 0, 0.4), w('there', 0.4, 0.8), w('again', 2, 2.4), w('friend', 2.4, 2.8)]))
      .toEqual([['hello there', 0, 0.8], ['again friend', 2, 2.8]])
  })

  it('ends a caption at the end of a sentence, though not after a single word', () => {
    const texts = (words: TimedWord[]) => groupWords(words).map((c) => c.text)
    expect(texts([w('It', 0, 0.2), w('is', 0.2, 0.4), w('done.', 0.4, 0.7), w('Next', 0.7, 0.9), w('one', 0.9, 1.1)]))
      .toEqual(['It is done.', 'Next one'])
    expect(texts([w('Yes.', 0, 0.2), w('Sure', 0.2, 0.4)])).toEqual(['Yes. Sure'])
  })

  it('never makes a caption longer than 2.8 s or two lines of 22 characters', () => {
    const slow = groupWords(Array.from({ length: 20 }, (_, i) => w(`word${i}`, i * 0.5, i * 0.5 + 0.45)))
    for (const c of slow) expect(c.end - c.start).toBeLessThanOrEqual(2.81)
    const fast = groupWords(Array.from({ length: 20 }, (_, i) => w('abcdefghij', i / 10, (i + 1) / 10)))
    expect(fast[0].text).toHaveLength(43)
    expect(fast.every((c) => c.text.length <= 44)).toBe(true)
  })

  it('gives nothing for nothing', () => {
    expect(groupWords([])).toEqual([])
  })
})

describe('wrap', () => {
  const lines = (text: string) => wrap(text.split(' ')).map((line) => line.join(' '))

  it('keeps short text on one line and splits longer text into two balanced lines', () => {
    expect(lines('Hello there')).toEqual(['Hello there'])
    expect(lines('We slip into the dark tunnel under the gate')).toEqual(['We slip into the dark', 'tunnel under the gate'])
  })

  it('leaves whole what cannot be split into two short enough lines', () => {
    expect(lines('x'.repeat(40))).toHaveLength(1)
  })
})
