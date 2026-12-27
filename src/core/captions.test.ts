import cases from '../../assets/script/tests/caption_cases.json'
import { groupWords, joinWords, openingText, withoutStop, wrap } from './captions'
import type { TimedWord } from './playback'

/** caption_cases.json is shared with test_captions.py: preview and render must group and wrap the same way. */
const w = (text: string, start: number, end: number, speaker?: string | null): TimedWord => ({ key: `${start}`, text, start, end, speaker })
const timed = (words: (string | number | null)[][]) =>
  words.map(([text, start, end, speaker]) => w(text as string, start as number, end as number, speaker as string | null | undefined))

describe('words written without spaces', () => {
  it.each(cases.wrapWords)('wraps $words.0', ({ words, lines }) => {
    expect(wrap(words).map(joinWords)).toEqual(lines)
  })
})

describe('groupWords', () => {
  it.each(cases.group)('$name', ({ words, captions }) => {
    expect(groupWords(timed(words)).map((c) => [c.text, c.start, c.end])).toEqual(captions)
  })

  it.each(cases.short)('a few words at a time: $name', ({ words, captions }) => {
    expect(groupWords(timed(words), 'short').map((c) => [c.text, c.start, c.end])).toEqual(captions)
  })

  it('gives nothing for nothing', () => {
    expect(groupWords([])).toEqual([])
  })
})

describe('the stop a short caption is shown without', () => {
  it.each(cases.stops)('%s', (text, shown) => {
    expect(withoutStop(text)).toBe(shown)
  })
})

describe('the opening title', () => {
  it.each(cases.opening)('$name', ({ words, text }) => {
    expect(openingText(timed(words))).toBe(text)
  })
})

describe('wrap', () => {
  it.each(cases.wrap)('$text', ({ text, lines }) => {
    expect(wrap(text.split(' ')).map((line) => line.join(' '))).toEqual(lines)
  })
})
