/** How words become captions. A copy of group_words and wrap in assets/script/captions.py: change them together. */
import type { TimedWord } from './playback'

const MAX_CHARS = 22 // per caption line
const MAX_LINES = 2
const MAX_SECONDS = 2.8
const MAX_GAP = 0.6 // silence that ends a caption

export interface Caption {
  start: number
  end: number
  text: string
  words: TimedWord[]
}

/** The scripts written without spaces between words; the same ranges as _UNSPACED in captions.py. */
const UNSPACED = /^[\u0e00-\u109f\u1780-\u17ff\u3000-\u30ff\u31f0-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uff9f\u{20000}-\u{3ffff}]/u

/** What goes between two words: nothing where both sides of the join are written without spaces. */
export const separator = (left: string, right: string) =>
  UNSPACED.test([...left].at(-1) ?? '') && UNSPACED.test(right) ? '' : ' '

export const joinWords = (words: string[]) => words.reduce((out, word) => (out ? out + separator(out, word) + word : word), '')

/** Characters as Python counts them, so an emoji is one. */
const length = (text: string) => [...text].length

/** A caption ends at a pause, at the end of a sentence, at another speaker, or when it is full. */
export function groupWords(words: TimedWord[]): Caption[] {
  const captions: Caption[] = []
  let current: TimedWord[] = []
  const flush = () => {
    if (current.length === 0) return
    captions.push({ start: current[0].start, end: current[current.length - 1].end, text: joinWords(current.map((w) => w.text)), words: current })
    current = []
  }
  for (const word of words) {
    const last = current.at(-1)
    if (last) {
      const full = length(joinWords([...current, word].map((w) => w.text))) > MAX_CHARS * MAX_LINES
      const slow = word.end - current[0].start > MAX_SECONDS
      const paused = word.start - last.end > MAX_GAP
      const sentenceOver = /[.?!]$/.test(last.text) && current.length >= 2
      const another = last.speaker && word.speaker && word.speaker !== last.speaker
      if (full || slow || paused || sentenceOver || another) flush()
    }
    current.push(word)
  }
  flush()
  return captions
}

/**
 * Splits a caption's or a title's words into two lines of similar length when one line would be too long. `between`
 * says what joins two words.
 */
export function wrap(words: string[], maxChars = MAX_CHARS, between = separator): string[][] {
  const gaps = words.slice(1).map((word, i) => between(words[i], word).length)
  const total = words.reduce((sum, word) => sum + length(word), 0) + gaps.reduce((sum, gap) => sum + gap, 0)
  if (total <= maxChars || words.length < 2) return [words]
  let split = 0
  let bestGap = total
  let first = length(words[0]) // the length of the first line
  for (let i = 1; i < words.length; i++) {
    const second = total - first - gaps[i - 1]
    const gap = Math.abs(first - second)
    if (Math.max(first, second) <= maxChars * 1.25 && gap < bestGap) {
      split = i
      bestGap = gap
    }
    first += gaps[i - 1] + length(words[i])
  }
  return split ? [words.slice(0, split), words.slice(split)] : [words]
}
