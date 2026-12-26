/**
 * What can be taken out of the edit in one go: filler words, words said twice, long pauses and retakes. Everything is
 * worked out from the script as it is now, and applying only trims, splits and drops cuts. All but a retake lie within
 * one cut.
 *
 * `from` and `to` are edges cuts.txt can write, chosen so that no other word's middle falls between them.
 */
import { joinWords } from './captions'
import { clipName, durationOf, nameOf } from './clipName'
import { newId } from './id'
import { lookup } from './lookup'
import { cutSeconds, cutStarts } from './playback'
import { edgeBetween, scriptWords, SENTENCE_END, wordsBetween } from './script'
import type { ScriptWord, Transcripts } from './script'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Word } from './types'

/** A stretch of one cut to remove, in source seconds. `to` is Infinity for the rest of a cut that runs to its clip's end. */
interface Span {
  cutIndex: number
  from: number
  to: number
}

/** A take as it plays: from a source time in one cut to one in the same or a later cut. */
export interface Take {
  text: string
  cutIndex: number
  from: number
  lastCutIndex: number
  to: number
}

export interface Suggestion extends Span {
  /** Names the words by their place in their clip, so it stays the same when cuts change. */
  name: string
  /** `name` and the cut it is in, which tells apart the copies of footage that plays twice. */
  id: string
  /** Each word it is about, by kind: what an untick is remembered by. */
  words: string[]
  kind: 'filler' | 'repeat' | 'pause' | 'retake'
  label: string
  /** A retake's words in the cuts after the first. */
  more?: Span[]
  retake?: { removed: Take; kept: Take }
  /** A filler by the English lists in a clip of another language, where it may well be a word. */
  foreign?: true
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
/** A take is compared with this many sentences of its clip that follow it. */
const NEXT_TAKES = 4
/** Fewer words than this are too little to tell a retake by. */
const SHORTEST_TAKE = 3
/** A first try broken off counts when this many opening words match. */
const FALSE_START = 4
/** A longer "sentence" is speech without punctuation or pauses: nobody retakes that, and comparing it would be slow. */
const LONGEST_TAKE = 200
/** Heard either side of a take's words when it is played, where no other word is that close. */
const TAKE_AIR = 0.15
/** The shortest piece that can be written: a hundredth over MIN_CUT_SECONDS. */
const SHORTEST = MIN_CUT_SECONDS + 0.01

/** A word as it is matched: no case, no punctuation. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '')
const bare = (text: string) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')

/**
 * Retakes, the filler phrases that often mean something, and fillers in a language the lists are not for, are for the
 * person to tick; the rest start ticked.
 */
export function startsTicked(suggestion: Suggestion): boolean {
  if (suggestion.kind === 'retake' || suggestion.foreign) return false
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

/** How a suggestion is told from others: by the words it lies between or covers, and by the cut they are in. */
function identity(kind: Suggestion['kind'], first: ScriptWord, last: ScriptWord, words: ScriptWord[]) {
  const clip = nameOf(first.file)
  const name = `${kind}:${clip}:${first.index}-${last.index}`
  const cutId = first.key.slice(0, first.key.lastIndexOf(':'))
  return { name, id: `${name}@${cutId}`, words: words.map((word) => `${kind}:${clip}:${word.index}`) }
}

/**
 * The ticks the person changed. An untick goes by the words, so no copy, cut or move can undo it: every copy of them
 * shows unticked. A tick is for one suggestion in one cut, so it is never passed on to another copy.
 */
export interface Ticks {
  off: ReadonlySet<string>
  /** By `list` and suggestion id, the words of each one ticked by hand. */
  on: ReadonlyMap<string, string[]>
}

export const NO_TICKS: Ticks = { off: new Set(), on: new Map() }

/** `list` counts the cut lists read from disk: their ids may name other footage than the same ids did before. */
export function isTicked(ticks: Ticks, suggestion: Suggestion, list: number): boolean {
  if (ticks.on.has(`${list}:${suggestion.id}`)) return true
  return startsTicked(suggestion) && !suggestion.words.some((word) => ticks.off.has(word))
}

export function setTick(ticks: Ticks, suggestion: Suggestion, ticked: boolean, list: number): Ticks {
  const on = new Map(ticks.on)
  if (ticked) return { off: ticks.off, on: on.set(`${list}:${suggestion.id}`, suggestion.words) }
  const gone = new Set(suggestion.words)
  for (const [key, words] of on) if (words.some((word) => gone.has(word))) on.delete(key)
  return { off: new Set([...ticks.off, ...gone]), on }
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
  const found: Suggestion[] = []
  for (const run of byCut(words)) {
    const add = (kind: 'filler' | 'repeat', first: number, length: number) => {
      const removed = span(run, first, first + length - 1)
      if (!removed) return
      const label = bare(joinWords(run.slice(first, first + length).map((w) => w.word.text)))
      const named = identity(kind, run[first], run[first + length - 1], run.slice(first, first + length))
      found.push({ ...named, kind, label, cutIndex: run[first].cutIndex, ...removed })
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
        found.push({ ...identity('pause', run[i - 1], run[i], [run[i]]), kind: 'pause', label, cutIndex: run[i].cutIndex, from, to })
      }
      silentFrom = Math.max(silentFrom, next.end)
    }
  }
  return found
}

/** Whether every cut after that of `a`, up to that of `b`, is of the same clip and further on in it. */
function runsOn(a: ScriptWord, b: ScriptWord, cuts: Cut[]): boolean {
  const clip = clipName(a.file)
  for (let i = a.cutIndex + 1; i <= b.cutIndex; i++) {
    // a cut without words counts too: a cutaway is not part of a take
    const [before, cut] = [cuts[i - 1], cuts[i]]
    if (clipName(cut.file) !== clip || before.end === null || cut.start < before.end - EPS) return false
  }
  return true
}

/**
 * The words as sentences: each ends at its punctuation, at a long silence in the recording, or where another speaker,
 * clip or earlier part of the clip comes in. It goes by the recording, not by the edit, so that removing pauses or
 * fillers does not change what is found. Words cut out from between two count as speech, and still end a sentence with
 * their punctuation or another voice.
 */
function sentences(words: ScriptWord[], transcripts: Transcripts, cuts: Cut[]): ScriptWord[][] {
  const between = wordsBetween(transcripts)
  const carriesOn = (a: ScriptWord, b: ScriptWord) => {
    const { speaker } = a.word
    if (SENTENCE_END.test(a.word.text) || b.word.speaker !== speaker || !runsOn(a, b, cuts)) return false
    const cutOut = between(a, b)
    if (!cutOut || cutOut.some((word) => SENTENCE_END.test(word.text) || word.speaker !== speaker)) return false
    let quietFrom = a.word.end
    return [...cutOut, b.word].every((word) => {
      const silence = word.start - quietFrom
      quietFrom = Math.max(quietFrom, word.end)
      return silence <= LONG_PAUSE + EPS
    })
  }
  const result: ScriptWord[][] = []
  words.forEach((word, i) => {
    if (i > 0 && carriesOn(words[i - 1], word)) result[result.length - 1].push(word)
    else result.push([word])
  })
  return result
}

/** The length of the longest run of words, not necessarily together, that both say in the same order. */
function inCommon(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0)
  for (const word of a) {
    let diagonal = 0
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]
      row[j] = word === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1])
      diagonal = above
    }
  }
  return row[b.length]
}

/** Whether `b` is another go at `a`: it shares 0.7 of the words, or `a` breaks off after opening the same way. */
function saysAgain(a: string[], b: string[]): boolean {
  if (Math.min(a.length, b.length) < SHORTEST_TAKE || Math.max(a.length, b.length) > LONGEST_TAKE) return false
  if (a.length >= FALSE_START && a.length < b.length && a.slice(0, FALSE_START).every((word, i) => word === b[i])) return true
  // 2 * common / total >= 0.7, in whole numbers
  const needed = 7 * (a.length + b.length)
  return 20 * Math.min(a.length, b.length) >= needed && 20 * inCommon(a, b) >= needed
}

/** A sentence as it is compared. */
interface Line {
  words: ScriptWord[]
  said: string[]
  clip: string | null
}

/** Whether two sentences show some of the same footage, as when a line is copied to open the reel. */
const sameFootage = (a: Line, b: Line) => {
  const words = new Set(b.words.map((w) => w.index))
  return a.words.some((w) => words.has(w.index))
}

function takeOf(words: ScriptWord[], cuts: Cut[], runs: Map<number, ScriptWord[]>): Take {
  const first = words[0]
  const last = words[words.length - 1]
  const before = runs.get(first.cutIndex)!
  const after = runs.get(last.cutIndex)!
  const previous = before[before.indexOf(first) - 1]?.word.end ?? 0
  const following = after[after.indexOf(last) + 1]?.word.start ?? Infinity
  return {
    text: joinWords(words.map((w) => w.word.text)),
    cutIndex: first.cutIndex,
    from: Math.max(cuts[first.cutIndex].start, Math.min(first.word.start, Math.max(previous, first.word.start - TAKE_AIR))),
    lastCutIndex: last.cutIndex,
    to: Math.min(cuts[last.cutIndex].end ?? Infinity, Math.max(last.word.end, Math.min(following, last.word.end + TAKE_AIR))),
  }
}

/**
 * Sentences said again soon after by the same speaker in the same clip: every try but the last is offered, against the
 * one that stays. `words` are the script of `cuts`.
 */
export function findRetakes(words: ScriptWord[], transcripts: Transcripts, cuts: Cut[]): Suggestion[] {
  const lines: Line[] = sentences(words, transcripts, cuts).map((sentence) => ({
    words: sentence,
    said: sentence.map((w) => plain(w.word.text)).filter(Boolean),
    clip: clipName(sentence[0].file),
  }))
  // what follows each in its clip, and the take that stays in its place; from the last, so a chain ends at its last
  const later = new Map<string | null, number[]>()
  const kept: (number | undefined)[] = []
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    let next = later.get(line.clip)
    if (!next) later.set(line.clip, (next = []))
    for (const j of next) {
      const other = lines[j]
      if (other.words[0].word.speaker !== line.words[0].word.speaker) continue
      if (!saysAgain(line.said, other.said) || sameFootage(line, other)) continue
      const stays = kept[j] ?? j // the furthest of those that match, as they come in order
      if (!sameFootage(line, lines[stays])) kept[i] = stays // a chain can lead back to a copy of this very line
    }
    next.unshift(i)
    if (next.length > NEXT_TAKES) next.pop()
  }

  const runs = new Map(byCut(words).map((run) => [run[0].cutIndex, run]))
  return lines.flatMap(({ words: sentence }, i) => {
    const stays = kept[i]
    if (stays === undefined) return []
    const spans: Span[] = []
    for (const part of byCut(sentence)) {
      const run = runs.get(part[0].cutIndex)!
      const first = run.indexOf(part[0])
      const removed = span(run, first, first + part.length - 1)
      if (!removed) return [] // a word of it no cut can tell from its neighbour
      spans.push({ cutIndex: part[0].cutIndex, ...removed })
    }
    const [head, ...more] = spans
    const retake = { removed: takeOf(sentence, cuts, runs), kept: takeOf(lines[stays].words, cuts, runs) }
    const named = identity('retake', sentence[0], sentence[sentence.length - 1], sentence)
    const suggestion: Suggestion = { ...named, kind: 'retake', label: retake.removed.text, ...head, retake }
    if (more.length > 0) suggestion.more = more
    return [suggestion]
  })
}

/** Where the last word of each transcript ends, looked up once per list of words. */
const lastEnds = new WeakMap<Word[], number>()

/** A clip's length, or as much of it as its transcript shows. */
function clipLength(file: string, transcripts: Transcripts, durations: Durations): number {
  const known = durationOf(durations, file)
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

/**
 * The measured lengths by clip name. A cut clip not measured yet is taken to be as long as its transcript shows, or as
 * the furthest end written for it.
 */
export function knownLengths(cuts: Cut[], transcripts: Transcripts, durations: Durations): Durations {
  const known = new Map(Object.entries(durations))
  for (const { file, end } of cuts) {
    if (durationOf(durations, file) !== undefined) continue
    const name = nameOf(file)
    const length = Math.max(clipLength(file, transcripts, durations), end ?? 0, known.get(name) ?? 0)
    if (length > 0) known.set(name, length)
  }
  return Object.fromEntries(known)
}

/** Everything that can be cleaned up, in the order it plays. */
export function findCleanups(cuts: Cut[], transcripts: Transcripts, durations: Durations): Suggestion[] {
  const words = scriptWords(cuts, transcripts)
  const lengths = knownLengths(cuts, transcripts, durations)
  const runs = new Map(byCut(words).map((run) => [run[0].cutIndex, run]))
  const middle = ({ word }: ScriptWord) => (word.start + word.end) / 2
  /** A first or last word takes a short lead-in or tail with it, which would otherwise be left as a cut of silence. */
  const trimmed = <T extends Span>(s: T): T => {
    const cut = cuts[s.cutIndex]
    const run = runs.get(s.cutIndex)!
    let { from, to } = s
    if (from <= middle(run[0]) + EPS && from - cut.start < EDGE_SECONDS) from = cut.start
    if (to > middle(run[run.length - 1])) {
      const end = cut.start + (cutSeconds(cut, lengths) ?? 0)
      if (end - to < EDGE_SECONDS) to = cut.end ?? Infinity
    }
    return { ...s, from, to }
  }
  /** A take over several cuts goes whole: to the edges where it runs on, with any wordless cut between. */
  const toEdges = (s: Suggestion): Suggestion => {
    if (!s.more) return trimmed(s)
    const parts = new Map([s, ...s.more].map((part) => [part.cutIndex, trimmed<Span>(part)]))
    const last = s.more[s.more.length - 1].cutIndex
    const spans: Span[] = []
    for (let i = s.cutIndex; i <= last; i++) {
      const from = i === s.cutIndex ? parts.get(i)!.from : cuts[i].start
      const to = i === last ? parts.get(i)!.to : (cuts[i].end ?? Infinity)
      spans.push({ cutIndex: i, from, to })
    }
    const [head, ...more] = spans
    return { ...s, ...head, more }
  }
  /** `er` is "he" in German and `um` is "a" in Portuguese. An unknown language is taken for English. */
  const foreign = (s: Suggestion): Suggestion => {
    const file = clipName(cuts[s.cutIndex].file)
    const language = file === null ? null : lookup(transcripts, file)?.language
    return s.kind === 'filler' && language && language.toLowerCase() !== 'en' ? { ...s, foreign: true } : s
  }
  return [...findFillers(words).map(foreign), ...findPauses(words, LONG_PAUSE), ...findRetakes(words, transcripts, cuts)]
    .map(toEdges)
    .sort((a, b) => a.cutIndex - b.cutIndex || a.from - b.from)
}

/** What is left of [start, end) without the spans, none too short to write. */
function remaining(start: number, end: number, spans: Span[]): [number, number][] {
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
  const spans = new Map<number, Span[]>()
  for (const suggestion of suggestions) {
    for (const span of [suggestion, ...(suggestion.more ?? [])]) {
      const list = spans.get(span.cutIndex)
      if (list) list.push(span)
      else spans.set(span.cutIndex, [span])
    }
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
  const lengths = knownLengths(cuts, transcripts, durations)
  const length = (list: Cut[]) => cutStarts(list, lengths).at(-1)!
  return Math.max(0, length(cuts) - length(applySuggestions(cuts, suggestions)))
}
