import cases from '../../assets/script/tests/caption_cases.json'
import { groupWords, joinWords, wrap } from './captions'
import type { TimedWord } from './playback'

/** caption_cases.json is shared with test_captions.py: preview and render must group and wrap the same way. */
const w = (text: string, start: number, end: number, speaker?: string | null): TimedWord => ({ key: `${start}`, text, start, end, speaker })

describe('words written without spaces', () => {
  it.each(cases.wrapWords)('wraps $words.0', ({ words, lines }) => {
    expect(wrap(words).map(joinWords)).toEqual(lines)
  })
})

describe('groupWords', () => {
  it.each(cases.group)('$name', ({ words, captions }) => {
    const found = groupWords(words.map(([text, start, end, speaker]) => w(text as string, start as number, end as number, speaker as string | null | undefined)))
    expect(found.map((c) => [c.text, c.start, c.end])).toEqual(captions)
  })

  it('gives nothing for nothing', () => {
    expect(groupWords([])).toEqual([])
  })
})

describe('wrap', () => {
  it.each(cases.wrap)('$text', ({ text, lines }) => {
    expect(wrap(text.split(' ')).map((line) => line.join(' '))).toEqual(lines)
  })
})
