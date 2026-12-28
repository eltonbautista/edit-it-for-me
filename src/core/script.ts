import { joinWords, separator } from './captions'
/**
 * The script is a view of the cut list: a word shows in a cut when the middle of it is in [start, end). Editing the
 * script only trims, splits, moves and joins cuts.
 *
 * cuts.txt keeps hundredths of a second, so every edge made here is one, chosen so that the same words are on the
 * same side of it after a save and reload. Words whose middles have no hundredth between them can't be told apart
 * by any cut: they are removed or taken only when all of them are.
 */
import { clipName } from './clipName'
import { newId } from './id'
import { lookup } from './lookup'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, Transcript, Word } from './types'

export interface ScriptWord {
  /** `cutId:index`: one word in one copy of its clip. */
  key: string
  cutIndex: number
  file: string
  /** Where the word is in transcript.words. */
  index: number
  word: Word
}

export interface Paragraph {
  id: string
  speaker: string | null
  words: ScriptWord[]
}

/** Keyed by clipName. */
export type Transcripts = Record<string, Transcript>

/** Allows for floating point: a middle this close under a time counts as at it. */
const EPS = 1e-6
/** The shortest piece that can be written, in hundredths: one over MIN_CUT_SECONDS. */
const SHORTEST = Math.round(MIN_CUT_SECONDS * 100) + 1
const PAUSE_SECONDS = 1.2
const PARAGRAPH_WORDS = 80
export const SENTENCE_END = /[.?!…。？！]["'”’)]*$/
/** Footage left after the last transcribed word, or before the first, when an edge is restored all the way to it. */
const RESTORE_TAIL = 0.3
/** The longest a corrected word can be: what a caption can show (MAX_SHOWN in captions.py). */
export const WORD_CHARS = 80
export const NAME_CHARS = 40

/** One clip's words ordered by their middles, so a cut holds a run of them. */
interface Timeline {
  words: Word[]
  mids: number[]
  /** Where each is in transcript.words. */
  index: number[]
  /** Where each word of transcript.words is here. */
  at: number[]
}

/** Sorted once per list of words: a correction makes a new list, so an entry never goes stale. */
const sorted = new WeakMap<Word[], Timeline>()

/** The timeline of a cut's clip, or null when it has no transcript. */
function timelines(transcripts: Transcripts): (file: string) => Timeline | null {
  return (file) => {
    const name = clipName(file)
    const words = name === null ? undefined : lookup(transcripts, name)?.words
    if (!words) return null
    let timeline = sorted.get(words)
    if (!timeline) {
      const order = words
        .map((word, index) => ({ word, index, mid: (word.start + word.end) / 2 }))
        .sort((a, b) => a.mid - b.mid)
      const at: number[] = []
      order.forEach((o, i) => (at[o.index] = i))
      timeline = { words: order.map((o) => o.word), mids: order.map((o) => o.mid), index: order.map((o) => o.index), at }
      sorted.set(words, timeline)
    }
    return timeline
  }
}

/** How many words have their middle before `time`. */
function wordsBefore({ mids }: Timeline, time: number): number {
  let low = 0
  let high = mids.length
  while (low < high) {
    const half = (low + high) >> 1
    if (mids[half] < time - EPS) low = half + 1
    else high = half
  }
  return low
}

/** The words a cut holds, as positions [from, to) in its timeline. */
function held(timeline: Timeline, cut: Cut): [number, number] {
  const from = wordsBefore(timeline, cut.start)
  return [from, cut.end === null ? timeline.mids.length : wordsBefore(timeline, cut.end)]
}

/** The last hundredth at or before a time, counted in hundredths. */
const hundredth = (time: number) => Math.floor((time + EPS) * 100)

/** The first and last hundredth a cut edge can be at to fall just before word `at`. */
function window({ mids }: Timeline, at: number): [number, number] {
  return [at > 0 ? hundredth(mids[at - 1]) + 1 : 0, at < mids.length ? hundredth(mids[at]) : Infinity]
}

/** A cut edge just before word `at`, as near to `want` as cuts.txt can write it. */
function edge(timeline: Timeline, at: number, want: number): number {
  const [first, last] = window(timeline, at)
  return first > last ? want : Math.min(Math.max(Math.round(want * 100), first), last) / 100
}

/**
 * A cut edge between two words, as near the middle of the gap as cuts.txt can write it, or null when no cut can tell
 * them apart. `a` is the one whose middle comes first.
 */
export function edgeBetween(a: Word, b: Word): number | null {
  const first = hundredth((a.start + a.end) / 2) + 1
  const last = hundredth((b.start + b.end) / 2)
  return first > last ? null : Math.min(Math.max(Math.round((a.end + b.start) * 50), first), last) / 100
}

/** Words `at - 1` and `at` can't be put on two sides of a cut edge. */
function inseparable(timeline: Timeline, at: number): boolean {
  const [first, last] = window(timeline, at)
  return first > last
}

/** Which of the words [from, to) are chosen; words that can't be told apart count only when all of them are. */
function choose(timeline: Timeline, from: number, to: number, chosen: (at: number) => boolean): boolean[] {
  const flags: boolean[] = []
  for (let start = from; start < to; ) {
    let end = start + 1
    while (end < to && inseparable(timeline, end)) end++
    let all = true
    for (let at = start; at < end; at++) all &&= chosen(at)
    for (let at = start; at < end; at++) flags.push(all)
    start = end
  }
  return flags
}

interface Piece {
  chosen: boolean
  start: number
  end: number | null
}

/**
 * The cut divided where `flags` (one for each word it holds, from `from`) change, in the middle of the gap between
 * the two words. A short piece is widened as far as its words allow, and dropped if it is still too short.
 */
function divide(timeline: Timeline, cut: Cut, from: number, flags: boolean[]): Piece[] {
  const { words } = timeline
  const to = from + flags.length
  const breaks: number[] = []
  for (let at = from + 1; at < to; at++) if (flags[at - from] !== flags[at - from - 1]) breaks.push(at)
  if (breaks.length === 0) return [{ chosen: flags[0] ?? false, start: cut.start, end: cut.end }]

  const at = [from, ...breaks, to]
  const outer = [edge(timeline, from, cut.start), cut.end === null ? null : edge(timeline, to, cut.end)] as const
  const inner = breaks.map((b) => edge(timeline, b, (words[b - 1].end + words[b].start) / 2))
  const edges = [outer[0], ...inner, outer[1]]

  return at.slice(0, -1).flatMap((first, i) => {
    let start = edges[i] as number
    let end = edges[i + 1]
    if (end !== null && Math.round((end - start) * 100) < SHORTEST) {
      const latest = Math.min(window(timeline, at[i + 1])[1] / 100, outer[1] ?? Infinity)
      end = Math.max(end, Math.min(latest, Math.round(start * 100 + SHORTEST) / 100))
      const earliest = Math.max(window(timeline, first)[0] / 100, outer[0])
      start = Math.min(start, Math.max(earliest, Math.round(end * 100 - SHORTEST) / 100))
      if (end - start <= MIN_CUT_SECONDS + EPS) return []
    }
    return [{ chosen: flags[first - from], start, end }]
  })
}

/** The words each cut holds that are in `keys`, or null when a cut has no transcript or no words. */
function chosenIn(cut: Cut, timeline: Timeline | null, keys: Set<string>) {
  if (!timeline) return null
  const [from, to] = held(timeline, cut)
  if (from >= to) return null
  return { timeline, from, flags: choose(timeline, from, to, (at) => keys.has(`${cut.id}:${timeline.index[at]}`)) }
}

/** The words of the edit in the order they play. Clips without a transcript give none. */
export function scriptWords(cuts: Cut[], transcripts: Transcripts): ScriptWord[] {
  const timelineOf = timelines(transcripts)
  const result: ScriptWord[] = []
  cuts.forEach((cut, cutIndex) => {
    const timeline = timelineOf(cut.file)
    if (!timeline) return
    const [from, to] = held(timeline, cut)
    for (let at = from; at < to; at++) {
      const index = timeline.index[at]
      result.push({ key: `${cut.id}:${index}`, cutIndex, file: cut.file, index, word: timeline.words[at] })
    }
  })
  return result
}

/**
 * For two words of one clip that are next to each other in the script: the words of its transcript between them, which
 * are not in the edit there, or null when the second is not further on in the clip.
 */
export function wordsBetween(transcripts: Transcripts): (a: ScriptWord, b: ScriptWord) => Word[] | null {
  const timelineOf = timelines(transcripts)
  return (a, b) => {
    const timeline = timelineOf(a.file)
    if (!timeline) return null
    const from = timeline.at[a.index]
    const to = timeline.at[b.index]
    return to > from ? timeline.words.slice(from + 1, to) : null
  }
}

/** The script in readable blocks: a new one for another speaker or clip, after a pause, or when one is long. */
export function paragraphs(words: ScriptWord[]): Paragraph[] {
  const result: Paragraph[] = []
  let previous: ScriptWord | undefined
  for (const word of words) {
    const current = result.at(-1)
    const fresh =
      !current || !previous ||
      word.word.speaker !== previous.word.speaker ||
      (word.file !== previous.file && clipName(word.file) !== clipName(previous.file)) ||
      // only inside one cut: across two, the time between the words is not a pause anyone hears
      (word.cutIndex === previous.cutIndex && word.word.start - previous.word.end > PAUSE_SECONDS + EPS) ||
      (current.words.length >= PARAGRAPH_WORDS && SENTENCE_END.test(previous.word.text))
    if (fresh) result.push({ id: word.key, speaker: word.word.speaker, words: [word] })
    else current.words.push(word)
    previous = word
  }
  return result
}

/** The cuts without these words. What is left of a cut keeps its id and comment on its first piece. */
export function removeWords(cuts: Cut[], words: ScriptWord[], transcripts: Transcripts): Cut[] {
  const timelineOf = timelines(transcripts)
  const keys = new Set(words.map((w) => w.key))
  return cuts.flatMap((cut) => {
    const found = chosenIn(cut, timelineOf(cut.file), keys)
    if (!found || !found.flags.includes(true)) return [cut]
    return divide(found.timeline, cut, found.from, found.flags)
      .filter((piece) => !piece.chosen)
      .map(({ start, end }, i) => (i === 0 ? { ...cut, start, end } : { id: newId(), file: cut.file, start, end }))
  })
}

/** The footage under these words as new cuts, for moving or copying. A whole cut brings its comment. */
export function takeWords(cuts: Cut[], words: ScriptWord[], transcripts: Transcripts): Cut[] {
  const timelineOf = timelines(transcripts)
  const keys = new Set(words.map((w) => w.key))
  return cuts.flatMap((cut) => {
    const found = chosenIn(cut, timelineOf(cut.file), keys)
    if (!found) return []
    if (!found.flags.includes(false)) return [{ ...cut, id: newId() }]
    return divide(found.timeline, cut, found.from, found.flags)
      .filter((piece) => piece.chosen)
      .map(({ start, end }) => ({ id: newId(), file: cut.file, start, end }))
  })
}

/**
 * Puts `pieces` in just before a word (null = at the end), splitting its cut if the word is not the first in it.
 * `before` may come from the list as it was before a removeWords. Throws RangeError if the word is not there.
 */
export function insertCuts(cuts: Cut[], pieces: Cut[], before: ScriptWord | null, transcripts: Transcripts): Cut[] {
  const added = pieces.map((piece) => ({ ...piece, id: newId() }))
  if (!before) return [...cuts, ...added]

  const timeline = timelines(transcripts)(before.file)
  const word = timeline ? timeline.index.indexOf(before.index) : -1
  // the word is in the cut it was in, or in a later piece split off that cut
  const home = cuts.findIndex((cut) => cut.id === before.key.slice(0, before.key.lastIndexOf(':')))
  let i = -1
  for (let at = home; timeline && at >= 0 && at < cuts.length; at++) {
    if (at > home && !resumption(cuts, at - 1)) break
    const [from, to] = held(timeline, cuts[at])
    if (word >= from && word < to) {
      i = at
      break
    }
  }
  if (!timeline || i < 0) throw new RangeError('The word to paste before is no longer in the cuts')

  const cut = cuts[i]
  const [from, to] = held(timeline, cut)
  let split = word
  while (split > from && inseparable(timeline, split)) split--
  const flags = Array.from({ length: to - from }, (_, n) => from + n >= split)
  const halves = split === from ? [] : divide(timeline, cut, from, flags)
  const head = halves.filter((half) => !half.chosen).map(({ start, end }) => ({ ...cut, start, end }))
  const tail = halves
    .filter((half) => half.chosen)
    .map(({ start, end }) => (head.length > 0 ? { id: newId(), file: cut.file, start, end } : { ...cut, start, end }))
  const rest = split === from ? [cut] : tail
  return [...cuts.slice(0, i), ...head, ...added, ...rest, ...cuts.slice(i + 1)]
}

/** The next cut, when it carries on later in the same clip: what lies between the two has been left out. */
function resumption(cuts: Cut[], cutIndex: number): { cut: Cut; end: number; next: Cut } | null {
  const cut = cuts[cutIndex]
  const next = cuts[cutIndex + 1]
  if (!cut || !next || cut.end === null || next.start < cut.end - EPS) return null
  return clipName(cut.file) === clipName(next.file) ? { cut, end: cut.end, next } : null
}

/** Which words of each clip play anywhere in the edit, by their place in its timeline. */
function playing(cuts: Cut[], timelineOf: (file: string) => Timeline | null): Map<Timeline, boolean[]> {
  const result = new Map<Timeline, boolean[]>()
  for (const cut of cuts) {
    const timeline = timelineOf(cut.file)
    if (!timeline) continue
    const [from, to] = held(timeline, cut)
    let played = result.get(timeline)
    if (!played) result.set(timeline, (played = []))
    for (let at = from; at < to; at++) played[at] = true
  }
  return result
}

/**
 * The words left out between a cut and the next one of its clip that can be brought back: those that play nowhere in
 * the edit (one that was moved elsewhere would be said twice). `free` marks them among the words from `from` on.
 */
function between(cuts: Cut[], cutIndex: number, timelineOf: (file: string) => Timeline | null, played: Map<Timeline, boolean[]>) {
  const gap = resumption(cuts, cutIndex)
  const timeline = gap && timelineOf(gap.cut.file)
  if (!gap || !timeline) return null
  const from = wordsBefore(timeline, gap.end)
  const free = choose(timeline, from, wordsBefore(timeline, gap.next.start), (at) => !played.get(timeline)?.[at])
  const words = timeline.words.slice(from, from + free.length).filter((_, i) => free[i])
  return words.length > 0 ? { ...gap, timeline, from, free, words } : null
}

/** What can be restored between cuts: after which cut, and the words. */
export function hiddenBetween(cuts: Cut[], transcripts: Transcripts): { cutIndex: number; words: Word[] }[] {
  const timelineOf = timelines(transcripts)
  const played = playing(cuts, timelineOf)
  return cuts.flatMap((_, cutIndex) => {
    const found = between(cuts, cutIndex, timelineOf, played)
    return found ? [{ cutIndex, words: found.words }] : []
  })
}

/**
 * Brings back what hiddenBetween offers. With nothing in between playing elsewhere, the two cuts are joined; else
 * each stretch of free words goes onto the cut it touches, or becomes a cut of its own. Throws RangeError if there is
 * nothing to restore.
 */
export function restoreAfter(cuts: Cut[], cutIndex: number, transcripts: Transcripts): Cut[] {
  const timelineOf = timelines(transcripts)
  const found = between(cuts, cutIndex, timelineOf, playing(cuts, timelineOf))
  if (!found) throw new RangeError(`Nothing was left out after cut ${cutIndex}`)
  const { cut, next, end, timeline, from, free } = found
  let replaced: Cut[]
  if (!free.includes(false)) {
    const joined: Cut = { ...cut, end: next.end }
    if (next.note !== undefined) joined.note = cut.note === undefined ? next.note : `${cut.note}\n${next.note}`
    replaced = [joined]
  } else {
    const left = { ...cut }
    const right = { ...next }
    const pieces = divide(timeline, { id: cut.id, file: cut.file, start: end, end: next.start }, from, free)
    if (free[0] && pieces[0]?.chosen) left.end = pieces.shift()!.end
    if (free.at(-1) && pieces.at(-1)?.chosen) right.start = pieces.pop()!.start
    const own = pieces.filter((piece) => piece.chosen).map((piece) => ({ id: newId(), file: cut.file, start: piece.start, end: piece.end }))
    replaced = [left, ...own, right]
  }
  return [...cuts.slice(0, cutIndex), ...replaced, ...cuts.slice(cutIndex + 2)]
}

/**
 * For a script edit that removed the first cut: its comments, which open the file, move to the cut now first. With no
 * cut left there is nowhere to keep them.
 */
export function keepComments(before: Cut[], after: Cut[]): Cut[] {
  const gone = before[0]
  const [first, ...rest] = after
  if (!gone || !first || (gone.note === undefined && !gone.lead) || after.some((cut) => cut.id === gone.id)) return after
  const moved: Cut = { ...first }
  const notes = [gone.note, first.note].filter((note) => note !== undefined)
  if (notes.length > 0) moved.note = notes.join('\n')
  // the lines as written, when both had them; serializeCuts writes from the note if these don't say the same
  if (gone.lead || first.lead) moved.lead = [...(gone.lead ?? []), ...(first.lead ?? [])]
  return [moved, ...rest]
}

interface HiddenEdge {
  /** The first cut of a run of one clip ('before'), or its last ('after'). */
  cutIndex: number
  side: 'before' | 'after'
  words: Word[]
}

/**
 * The words left out before the first cut and after the last cut of each run of one clip (cuts that resume one
 * another). Only the stretch up to a word that plays somewhere in the edit: restoring never says a word twice. A cut
 * that shows no words offers nothing, as there is no place in the script to show it.
 */
export function hiddenAtEdges(cuts: Cut[], transcripts: Transcripts): HiddenEdge[] {
  const timelineOf = timelines(transcripts)
  const everywhere = playing(cuts, timelineOf)
  return cuts.flatMap((cut, cutIndex) => {
    const timeline = timelineOf(cut.file)
    if (!timeline) return []
    const [from, to] = held(timeline, cut)
    if (from >= to) return []
    const played = everywhere.get(timeline)!
    const edges: HiddenEdge[] = []
    if (!resumption(cuts, cutIndex - 1)) {
      let at = from
      while (at > 0 && !played[at - 1]) at--
      while (at > 0 && at < from && inseparable(timeline, at)) at++ // no cut could tell it from one that plays
      if (at < from) edges.push({ cutIndex, side: 'before', words: timeline.words.slice(at, from) })
    }
    if (!resumption(cuts, cutIndex)) {
      let end = to
      while (end < timeline.words.length && !played[end]) end++
      while (end < timeline.words.length && end > to && inseparable(timeline, end)) end--
      if (end > to) edges.push({ cutIndex, side: 'after', words: timeline.words.slice(to, end) })
    }
    return edges
  })
}

/**
 * Stretches a cut over what hiddenAtEdges offers: up to the middle of the gap before the next word that plays, or
 * just past the clip's last word (never past `duration`, the clip's length, when it is known). Throws RangeError if
 * there is nothing to restore.
 */
export function restoreEdge(
  cuts: Cut[], cutIndex: number, side: HiddenEdge['side'], transcripts: Transcripts, duration = Infinity,
): Cut[] {
  const offer = hiddenAtEdges(cuts, transcripts).find((e) => e.cutIndex === cutIndex && e.side === side)
  if (!offer) throw new RangeError(`Nothing was left out ${side} cut ${cutIndex}`)
  const cut = cuts[cutIndex]
  const timeline = timelines(transcripts)(cut.file) as Timeline
  const { words } = timeline
  const [from, to] = held(timeline, cut)
  let restored: Cut
  if (side === 'before') {
    const at = from - offer.words.length
    const want = at === 0 ? words[0].start - RESTORE_TAIL : (words[at - 1].end + words[at].start) / 2
    restored = { ...cut, start: edge(timeline, at, want) }
  } else {
    const end = to + offer.words.length
    const last = words[end - 1].end
    const want = end === words.length ? Math.min(last + RESTORE_TAIL, duration) : (last + words[end].start) / 2
    restored = { ...cut, end: edge(timeline, end, want) }
  }
  return cuts.map((each, i) => (i === cutIndex ? restored : each))
}

/**
 * What can be typed as a word or a name: one line, no control characters or half characters (captions can't take
 * them), and no longer than `max`.
 */
export function cleanText(text: string, max: number): string {
  return text.replace(/\s+/g, ' ').replace(/\p{Cc}/gu, '').trim().slice(0, max).replace(/\p{Cs}/gu, '').trim()
}

/** The transcript with `change` made to each word it returns something new for; itself when none. */
function changeWords(t: Transcript, change: (word: Word, index: number) => Partial<Word> | null): Transcript {
  let changed = false
  const words = t.words.map((word, index) => {
    const patch = change(word, index)
    if (!patch) return word
    changed = true
    return { ...word, ...patch }
  })
  return changed ? { ...t, words } : t
}

/** Puts right what was heard. Empty text is refused. */
export function correctWord(t: Transcript, index: number, text: string): Transcript {
  const clean = cleanText(text, WORD_CHARS)
  return changeWords(t, (word, i) => (i === index && clean && word.text !== clean ? { text: clean } : null))
}

/** Renames a speaker (null: everyone without a name) throughout one clip. */
export function renameSpeaker(t: Transcript, from: string | null, to: string): Transcript {
  const name = cleanText(to, NAME_CHARS)
  return changeWords(t, (word) => (word.speaker === from && name && from !== name ? { speaker: name } : null))
}

/** Says who spoke these words. */
export function setSpeaker(t: Transcript, indexes: number[], to: string): Transcript {
  const name = cleanText(to, NAME_CHARS)
  const chosen = new Set(indexes)
  return changeWords(t, (word, i) => (chosen.has(i) && name && word.speaker !== name ? { speaker: name } : null))
}

/** A word as search compares it: lower case, letters and digits only. */
const searchable = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]+/gu, '').split(/\s+/).filter(Boolean)

/**
 * Where the script says `query`, each time as the words that say it. Case and punctuation are ignored; a match starts
 * at the start of a word, so it can be found while still being typed. Matches don't overlap. Words of a language
 * written without spaces are searched without them.
 */
export function findWords(words: ScriptWord[], query: string): ScriptWord[][] {
  const wanted = joinWords(searchable(query))
  if (!wanted) return []
  // the script as one line, which word is at each place in it, and where words start
  let line = ''
  const at: number[] = []
  const starts = new Set<number>()
  words.forEach(({ word }, i) => {
    for (const token of searchable(word.text)) {
      if (line && separator(line.slice(-2), token)) {
        line += ' '
        at.push(i)
      }
      starts.add(line.length)
      line += token
      for (let c = 0; c < token.length; c++) at.push(i)
    }
  })
  const found: ScriptWord[][] = []
  for (let from = line.indexOf(wanted); from >= 0; ) {
    const match = starts.has(from)
    if (match) {
      const inside = new Set(at.slice(from, from + wanted.length))
      found.push(Array.from(inside, (i) => words[i]).filter((w) => searchable(w.word.text).length > 0))
    }
    from = line.indexOf(wanted, from + (match ? wanted.length : 1))
  }
  return found
}
