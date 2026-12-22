/**
 * What can be taken out of the edit in one go: filler words, words said twice and long pauses. Everything is worked out
 * from the script as it is now, each within one cut, and applying only trims and splits cuts.
 *
 * `from` and `to` are edges cuts.txt can write, chosen so that no other word's middle falls between them.
 */
import { clipName } from './clipName'
import { newId } from './id'
import { lookup } from './lookup'
import { edgeBetween, scriptWords } from './script'
import type { ScriptWord, Transcripts } from './script'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Word } from './types'

export interface Suggestion {
  /** Names the words by their place in their clip, so it stays the same when cuts change. */
  id: string
  kind: 'filler' | 'repeat' | 'pause' | 'retake'
  label: string
  cutIndex: number
  /** Source seconds to remove. `to` is Infinity for the rest of a cut that runs to the end of its clip. */
  from: number
  to: number
}

/** Seconds by clip, as cuts.txt names it. */
type Durations = Record<string, number>

const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'mm', 'mhm'])
/** Often mean something, so they count only between commas, and the person ticks them. */
const PHRASES = ['like', 'you know', 'i mean', 'sort of', 'kind of', 'so', 'right', 'actually', 'basically'].map((p) => p.split(' '))
const COMMA = /[,，、]["'”’)]*$/
const LONGEST_REPEAT = 4
const REPEAT_WITHIN = 0.6
/** A pause longer than this is offered. */
const LONG_PAUSE = 0.7
/** Less than this between a first or last word and its cut's edge goes with the word, as when the word is deleted. */
const EDGE_SECONDS = 1
const EPS = 1e-6
/** The shortest piece that can be written: a hundredth over MIN_CUT_SECONDS. */
const SHORTEST = MIN_CUT_SECONDS + 0.01

/** A word as it is matched: no case, no punctuation. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
const bare = (text: string) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')

/** Fillers and repeats start ticked, apart from the phrases that often mean something. */
export function startsTicked(suggestion: Suggestion): boolean {
  return suggestion.kind !== 'filler' || FILLERS.has(plain(suggestion.label))
}

/** The words of each cut, apart. */
function byCut(words: ScriptWord[]): ScriptWord[][] {
  const runs: ScriptWord[][] = []
  words.forEach((word, i) => {
    if (word.cutIndex !== words[i - 1]?.cutIndex) runs.push([])
    runs[runs.length - 1].push(word)
  })
  return runs
}

/** Numbers the copies of a name, as the same words can play twice. */
function namer() {
  const seen = new Map<string, number>()
  return (kind: Suggestion['kind'], first: ScriptWord, last: ScriptWord) => {
    const name = `${kind}:${clipName(first.file)}:${first.index}-${last.index}`
    const copy = seen.get(name) ?? 0
    seen.set(name, copy + 1)
    return `${name}#${copy}`
  }
}

/** What removes words [first, last] of one cut's run and no others, or null when no cut can. */
function span(run: ScriptWord[], first: number, last: number): { from: number; to: number } | null {
  const { start, end } = run[first].word
  const tail = run[last].word
  const from = first === 0 ? Math.floor((Math.min(start, end) + EPS) * 100) / 100 : edgeBetween(run[first - 1].word, run[first].word)
  const past = Math.floor(((tail.start + tail.end) / 2 + EPS) * 100) + 1
  const to = last === run.length - 1 ? Math.max(Math.ceil((tail.end - EPS) * 100), past) / 100 : edgeBetween(tail, run[last + 1].word)
  return from === null || to === null ? null : { from, to }
}

/** How many words the phrase at `at` takes, when it is set off by commas on both sides; else 0. */
function setOff(run: ScriptWord[], at: number): number {
  if (at === 0 || !COMMA.test(run[at - 1].word.text)) return 0
  const phrase = PHRASES.find((words) => words.every((w, i) => run[at + i] && plain(run[at + i].word.text) === w))
  return phrase && COMMA.test(run[at + phrase.length - 1].word.text) ? phrase.length : 0
}

/** Whether the `length` words at `at` are said again straight after. */
function saidTwice(run: ScriptWord[], at: number, length: number): boolean {
  if (at + 2 * length > run.length) return false
  if (run[at + length].word.start - run[at + length - 1].word.end > REPEAT_WITHIN + EPS) return false
  let allFillers = true // those are offered as fillers already
  for (let i = at; i < at + length; i++) {
    const [a, b] = [run[i].word, run[i + length].word]
    const said = plain(a.text)
    if (!said || said !== plain(b.text) || a.speaker !== b.speaker) return false
    allFillers &&= FILLERS.has(said)
  }
  return !allFillers
}

/** Filler words, and the first of anything said twice in a row. */
export function findFillers(words: ScriptWord[]): Suggestion[] {
  const name = namer()
  const found: Suggestion[] = []
  for (const run of byCut(words)) {
    const add = (kind: 'filler' | 'repeat', first: number, length: number) => {
      const removed = span(run, first, first + length - 1)
      if (!removed) return
      const label = bare(run.slice(first, first + length).map((w) => w.word.text).join(' '))
      found.push({ id: name(kind, run[first], run[first + length - 1]), kind, label, cutIndex: run[first].cutIndex, ...removed })
    }
    for (let at = 0; at < run.length; at++) {
      const length = FILLERS.has(plain(run[at].word.text)) ? 1 : setOff(run, at)
      if (length) add('filler', at, length)
    }
    for (let at = 0; at < run.length; ) {
      let length = LONGEST_REPEAT
      while (length > 0 && !saidTwice(run, at, length)) length--
      if (length) add('repeat', at, length)
      at += length || 1
    }
  }
  return found
}

/** Silences between two words of a cut longer than `longest`, each shortened to `keep`, half on each side. */
export function findPauses(words: ScriptWord[], longest: number, keep = 0.25): Suggestion[] {
  const name = namer()
  const found: Suggestion[] = []
  for (const run of byCut(words)) {
    let silentFrom = run[0].word.end
    for (let i = 1; i < run.length; i++) {
      const next = run[i].word
      const pause = next.start - silentFrom
      const from = Math.round((silentFrom + keep / 2) * 100) / 100
      const to = Math.round((next.start - keep / 2) * 100) / 100
      if (pause > longest + EPS && to > from) {
        const label = `${pause.toFixed(1)} s pause`
        found.push({ id: name('pause', run[i - 1], run[i]), kind: 'pause', label, cutIndex: run[i].cutIndex, from, to })
      }
      silentFrom = Math.max(silentFrom, next.end)
    }
  }
  return found
}

/** Where the last word of each transcript ends, looked up once per list of words. */
const lastEnds = new WeakMap<Word[], number>()

/** A clip's length, or as much of it as its transcript shows. */
export function clipLength(file: string, transcripts: Transcripts, durations: Durations): number {
  const known = lookup(durations, file)
  if (known !== undefined) return known
  const name = clipName(file)
  const transcript = name === null ? undefined : lookup(transcripts, name)
  if (!transcript) return 0
  let last = lastEnds.get(transcript.words)
  if (last === undefined) {
    last = transcript.words.reduce((end, word) => Math.max(end, word.end), 0)
    lastEnds.set(transcript.words, last)
  }
  return Math.max(last, transcript.peaks.length / 20) // peaks are twenty a second
}

/** Everything that can be cleaned up, in the order it plays. */
export function findCleanups(cuts: Cut[], transcripts: Transcripts, durations: Durations): Suggestion[] {
  const words = scriptWords(cuts, transcripts)
  const runs = new Map(byCut(words).map((run) => [run[0].cutIndex, run]))
  const middle = ({ word }: ScriptWord) => (word.start + word.end) / 2
  /** A first or last word takes a short lead-in or tail with it, which would otherwise be left as a cut of silence. */
  const toEdges = (s: Suggestion): Suggestion => {
    const cut = cuts[s.cutIndex]
    const run = runs.get(s.cutIndex)!
    let { from, to } = s
    if (from <= middle(run[0]) + EPS && from - cut.start < EDGE_SECONDS) from = cut.start
    if (to > middle(run[run.length - 1])) {
      const end = cut.end ?? clipLength(cut.file, transcripts, durations)
      if (end - to < EDGE_SECONDS) to = cut.end ?? Infinity
    }
    return { ...s, from, to }
  }
  return [...findFillers(words), ...findPauses(words, LONG_PAUSE)]
    .map(toEdges)
    .sort((a, b) => a.cutIndex - b.cutIndex || a.from - b.from)
}

/** What is left of [start, end) without the spans, none too short to write. */
function remaining(start: number, end: number, spans: Suggestion[]): [number, number][] {
  const kept: [number, number][] = []
  let at = start
  for (const { from, to } of [...spans].sort((a, b) => a.from - b.from)) {
    if (from > at && at < end) kept.push([at, Math.min(from, end)])
    at = Math.max(at, to)
  }
  if (at < end) kept.push([at, end])
  // a word can be left in less than a cut can be: widen around it rather than lose it, joining pieces that then meet
  const written: [number, number][] = []
  for (const [from, to] of kept) {
    let piece: [number, number] = [from, to]
    if (to - from < SHORTEST - EPS) {
      const until = Math.min(end, Math.max(to, Math.round((from + SHORTEST) * 100) / 100))
      piece = [Math.max(start, Math.min(from, Math.round((until - SHORTEST) * 100) / 100)), until]
    }
    const last = written.at(-1)
    if (last && piece[0] <= last[1] + EPS) last[1] = Math.max(last[1], piece[1])
    else written.push(piece)
  }
  return written
}

/** The cuts without what the suggestions cover. The first piece of a cut keeps its id and comment. */
export function applySuggestions(cuts: Cut[], suggestions: Suggestion[]): Cut[] {
  const spans = new Map<number, Suggestion[]>()
  for (const suggestion of suggestions) {
    const list = spans.get(suggestion.cutIndex)
    if (list) list.push(suggestion)
    else spans.set(suggestion.cutIndex, [suggestion])
  }
  return cuts.flatMap((cut, i) => {
    const removed = spans.get(i)
    if (!removed) return [cut]
    return remaining(cut.start, cut.end ?? Infinity, removed).map(([start, to], piece) => {
      const end = to === Infinity ? null : to
      return piece === 0 ? { ...cut, start, end } : { id: newId(), file: cut.file, start, end }
    })
  })
}

/** How much shorter the edit gets; time that two suggestions share counts once. */
export function secondsSaved(cuts: Cut[], suggestions: Suggestion[], transcripts: Transcripts, durations: Durations): number {
  const length = (list: Cut[]) =>
    list.reduce((sum, cut) => sum + Math.max(0, (cut.end ?? clipLength(cut.file, transcripts, durations)) - cut.start), 0)
  return Math.max(0, length(cuts) - length(applySuggestions(cuts, suggestions)))
}
