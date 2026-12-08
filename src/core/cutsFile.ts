import { newId } from './id'
import { formatTime, parseTime } from './time'
import type { Cut, CutsDoc, ParseError } from './types'

/** reel_maker.py refuses a segment this short or shorter. */
const MIN_CUT_SECONDS = 0.05

/** filename (may contain spaces), start, end. Lazy `.+?` keeps the filename's inner spacing. */
const LINE = /^(.+?)\s+(\S+)\s+(\S+)$/

/** "# note" and "#note" both give "note". */
function commentText(line: string): string {
  return line.slice(1).replace(/^ /, '')
}

/** Reads cuts.txt. Bad lines go to `errors` (never silently dropped); good lines still become cuts. */
export function parseCuts(text: string): { doc: CutsDoc; errors: ParseError[] } {
  const cuts: Cut[] = []
  const errors: ParseError[] = []
  let pending: string[] = [] // comment lines waiting for the next cut

  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (line === '') return
    if (line.startsWith('#')) {
      pending.push(commentText(line))
      return
    }

    const fail = (message: string) => errors.push({ line: index + 1, message })
    const match = LINE.exec(line)
    if (!match) return fail(`Expected "filename start end", got: ${line}`)

    let start: number | null
    let end: number | null
    try {
      start = parseTime(match[2])
      end = parseTime(match[3])
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error))
    }
    if (start === null) return fail(`The start time can't be "end": ${line}`)
    if (end !== null && end - start <= MIN_CUT_SECONDS) {
      return fail(`The cut must end more than ${MIN_CUT_SECONDS} s after it starts: ${line}`)
    }

    const cut: Cut = { id: newId(), file: match[1], start, end }
    if (pending.length > 0) cut.note = pending.join('\n')
    pending = []
    cuts.push(cut)
  })

  return { doc: { cuts, trailingComments: pending }, errors }
}

function commentLine(text: string): string {
  return text === '' ? '#' : `# ${text}`
}

/** Writes a CutsDoc back to cuts.txt text, keeping every comment. Ends with a newline unless empty. */
export function serializeCuts(doc: CutsDoc): string {
  const lines: string[] = []
  for (const cut of doc.cuts) {
    if (cut.note !== undefined) lines.push(...cut.note.split('\n').map(commentLine))
    lines.push(`${cut.file} ${formatTime(cut.start)} ${cut.end === null ? 'end' : formatTime(cut.end)}`)
  }
  lines.push(...doc.trailingComments.map(commentLine))
  return lines.length > 0 ? lines.join('\n') + '\n' : ''
}
