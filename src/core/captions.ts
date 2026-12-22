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

/** Characters as Python counts them, so an emoji is one. */
const length = (text: string) => [...text].length

/** A caption ends at a pause, at the end of a sentence, or when it is full. */
export function groupWords(words: TimedWord[]): Caption[] {
  const captions: Caption[] = []
  let current: TimedWord[] = []
  const flush = () => {
    if (current.length === 0) return
    captions.push({ start: current[0].start, end: current[current.length - 1].end, text: current.map((w) => w.text).join(' '), words: current })
    current = []
  }
  for (const word of words) {
    const last = current.at(-1)
    if (last) {
      const full = length([...current, word].map((w) => w.text).join(' ')) > MAX_CHARS * MAX_LINES
      const slow = word.end - current[0].start > MAX_SECONDS
      const paused = word.start - last.end > MAX_GAP
      const sentenceOver = /[.?!]$/.test(last.text) && current.length >= 2
      if (full || slow || paused || sentenceOver) flush()
    }
    current.push(word)
  }
  flush()
  return captions
}

/** Splits a caption's or a title's words into two lines of similar length when one line would be too long. */
export function wrap(words: string[], maxChars = MAX_CHARS): string[][] {
  const total = length(words.join(' '))
  if (total <= maxChars || words.length < 2) return [words]
  let split = 0
  let bestGap = total
  let first = -1 // the length of the first line
  for (let i = 1; i < words.length; i++) {
    first += length(words[i - 1]) + 1
    const second = total - first - 1
    const gap = Math.abs(first - second)
    if (Math.max(first, second) <= maxChars * 1.25 && gap < bestGap) {
      split = i
      bestGap = gap
    }
  }
  return split ? [words.slice(0, split), words.slice(split)] : [words]
}
