/**
 * How words become captions, and the opening title. A copy of group_words, wrap, without_stop and opening in
 * assets/script/captions.py: change them together.
 */
import type { TimedWord } from './playback'
import type { ReelSettings } from './types'

/** How much one caption holds, for each captionLength: FULL and SHORT in captions.py. */
export const CAPTIONS = {
  full: { chars: 22, lines: 2, words: 44, seconds: 2.8, gap: 0.6, hold: 0, clauses: false, size: 0.062 },
  short: { chars: 18, lines: 1, words: 4, seconds: 1.6, gap: 0.35, hold: 0.5, clauses: true, size: 0.085 },
} as const

const SENTENCE_END = /[.?!。？！]$/
const CLAUSE_END = /[,;:、，；：]$/
/** Of the opening title: the characters it holds, the words that are more than a greeting, the silence that ends it. */
const OPENING_CHARS = 60
const OPENING_WORDS = 3
const OPENING_PAUSE = 1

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
export function groupWords(words: TimedWord[], captionLength: ReelSettings['captionLength'] = 'full'): Caption[] {
  const holds = CAPTIONS[captionLength]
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
      const full = length(joinWords([...current, word].map((w) => w.text))) > holds.chars * holds.lines || current.length === holds.words
      const slow = word.end - current[0].start > holds.seconds
      const paused = word.start - last.end > holds.gap
      const sentenceOver = holds.clauses
        ? SENTENCE_END.test(last.text) || (CLAUSE_END.test(last.text) && current.length >= 2)
        : /[.?!]$/.test(last.text) && current.length >= 2
      const another = last.speaker && word.speaker && word.speaker !== last.speaker
      if (full || slow || paused || sentenceOver || another) flush()
    }
    current.push(word)
  }
  flush()
  captions.slice(1).forEach((next, i) => {
    const wait = next.start - captions[i].end
    if (wait > 0 && wait <= holds.hold) captions[i].end = next.start
  })
  return captions
}

/** Without the full stop or comma it ends with; a question keeps its mark, and "U.S." its stops. */
export const withoutStop = (text: string) =>
  /(?:^|\s)(?:\p{L}\.){2,}$/u.test(text) ? text : text.replace(/[.…。,;:、，；：]+$/, '') || text

/**
 * The first thing said, for the opening title: the first sentence that is more than a greeting, up to its last comma
 * or word that fits when it is long.
 */
export function openingText(words: TimedWord[]): string {
  let first: string[] = [] // the first sentence of all, for when none is longer
  let said: string[] = []
  let before: TimedWord | undefined
  for (const word of words) {
    const another = before?.speaker && word.speaker && word.speaker !== before.speaker
    if (before && (SENTENCE_END.test(before.text) || word.start - before.end > OPENING_PAUSE || another)) {
      if (said.length >= OPENING_WORDS) break
      if (first.length === 0) first = said
      said = []
    }
    said.push(word.text)
    before = word
  }
  if (said.length < OPENING_WORDS && first.length > 0) said = first
  let fit = 0
  while (fit < said.length && length(joinWords(said.slice(0, fit + 1))) <= OPENING_CHARS) fit++
  if (fit === said.length) return withoutStop(joinWords(said))
  for (let n = fit; n >= OPENING_WORDS; n--) {
    if (CLAUSE_END.test(said[n - 1])) return withoutStop(joinWords(said.slice(0, n)))
  }
  return `${[...joinWords(said.slice(0, Math.max(1, fit)))].slice(0, OPENING_CHARS).join('')}…`
}

/**
 * Splits a caption's or a title's words into two lines of similar length when one line would be too long. `between`
 * says what joins two words.
 */
export function wrap(words: string[], maxChars: number = CAPTIONS.full.chars, between = separator): string[][] {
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
