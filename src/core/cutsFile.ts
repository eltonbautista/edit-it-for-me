import { newId } from './id'
import { messageOf } from './messageOf'
import { formatTime, parseTime } from './time'
import { MIN_CUT_SECONDS } from './types'
import type { Cut, CutsDoc, ParseError } from './types'

/** filename (may contain spaces), start, end. Lazy `.+?` keeps the filename's inner spacing, like Python's rsplit(maxsplit=2). */
const LINE = /^(.+?)\s+(\S+)\s+(\S+)$/

/** "# note" and "#note" both give "note". */
function commentText(line: string): string {
  return line.slice(1).replace(/^ /, '')
}

/** The comments in a block of raw lines, as note text (blank lines skipped). */
function commentsIn(raw: string[]): string[] {
  return raw.map((line) => line.trim()).filter((line) => line.startsWith('#')).map(commentText)
}

/** file, start and end of a cut line, or an error message. `end` as a start reads as 0, as reel_maker.py does. */
function readCutLine(line: string): { file: string; start: number; end: number | null } | { error: string } {
  const match = LINE.exec(line)
  if (!match) return { error: `Expected "filename start end", got: ${line}` }
  try {
    // "./" is how a name that would read as a comment, or lose its first space, is written
    return { file: match[1].replace(/^\.\/(?=[#\s])/, ''), start: parseTime(match[2]) ?? 0, end: parseTime(match[3]) }
  } catch (error) {
    return { error: messageOf(error) }
  }
}

/** What Python's splitlines, which reel_maker.py uses, also breaks a line at. */
// oxlint-disable-next-line no-control-regex -- the control characters are the point
const HIDDEN_BREAK = /[\r\v\f\x1c-\x1e\x85\u2028\u2029]/

/**
 * Reads cuts.txt. Bad lines go to `errors` (never silently dropped); good lines still become cuts.
 * Every line's original text is kept, so serializeCuts can write untouched parts back exactly as they were.
 */
export function parseCuts(text: string): { doc: CutsDoc; errors: ParseError[] } {
  const cuts: Cut[] = []
  const errors: ParseError[] = []
  let lead: string[] = [] // raw blank/comment lines waiting for the next cut
  const rows = text.replace(/^\ufeff/, '').split(/\r?\n/) // reel_maker.py would take the mark for part of a name
  const finalNewline = /\n$/.test(text)
  if (finalNewline || text === '') rows.pop() // the "line" after the last line break is not a line

  rows.forEach((raw, index) => {
    const line = raw.trim()
    const fail = (message: string) => errors.push({ line: index + 1, message })
    if (HIDDEN_BREAK.test(raw)) return fail('The line holds an invisible line break, where the render would cut it in two')
    if (line === '' || line.startsWith('#')) {
      lead.push(raw)
      return
    }
    const read = readCutLine(line)
    if ('error' in read) return fail(read.error)
    if (read.end !== null && read.end - read.start <= MIN_CUT_SECONDS) {
      return fail(`The cut must end more than ${MIN_CUT_SECONDS} s after it starts: ${line}`)
    }

    const cut: Cut = { id: newId(), file: read.file, start: read.start, end: read.end, line: raw }
    const notes = commentsIn(lead)
    if (notes.length > 0) cut.note = notes.join('\n')
    if (lead.length > 0) cut.lead = lead
    lead = []
    cuts.push(cut)
  })

  const doc: CutsDoc = { cuts, trailingComments: commentsIn(lead) }
  if (lead.length > 0) doc.trailingRaw = lead
  if (/\r\n/.test(text)) doc.eol = '\r\n'
  if (text !== '' && !finalNewline) doc.noFinalNewline = true
  return { doc, errors }
}

function commentLine(text: string): string {
  return text === '' ? '#' : `# ${text}`
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i])
}

/** True while the raw line still says exactly this cut's file, start and end (however the times were written). */
function lineStillFits(cut: Cut): boolean {
  if (cut.line === undefined) return false
  const read = readCutLine(cut.line.trim())
  return !('error' in read) && read.file === cut.file && read.start === cut.start && read.end === cut.end
}

/** Hundredths, or thousandths where rounding would move a time (one written by hand) and the words it holds. */
function writtenTime(seconds: number): string {
  const short = formatTime(seconds)
  return Math.abs((parseTime(short) as number) - seconds) < 1e-6 ? short : formatTime(seconds, 3)
}

/**
 * Writes a CutsDoc back to cuts.txt text, keeping every comment. Lines nobody changed are written exactly as they
 * were read (spacing, time style, comment style, blank lines, line endings); changed ones use the app's format.
 */
export function serializeCuts(doc: CutsDoc): string {
  const lines: string[] = []
  for (const cut of doc.cuts) {
    const notes = cut.note === undefined ? [] : cut.note.split('\n')
    if (cut.lead && sameList(commentsIn(cut.lead), notes)) lines.push(...cut.lead)
    else lines.push(...notes.map(commentLine))
    const file = /^[#\s]/.test(cut.file) ? `./${cut.file}` : cut.file
    lines.push(lineStillFits(cut) ? cut.line! : `${file} ${writtenTime(cut.start)} ${cut.end === null ? 'end' : writtenTime(cut.end)}`)
  }
  if (doc.trailingRaw && sameList(commentsIn(doc.trailingRaw), doc.trailingComments)) lines.push(...doc.trailingRaw)
  else lines.push(...doc.trailingComments.map(commentLine))

  if (lines.length === 0) return ''
  const eol = doc.eol ?? '\n'
  return lines.join(eol) + (doc.noFinalNewline ? '' : eol)
}
