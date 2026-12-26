import shared from '../../assets/script/tests/cut_lines.json'
import { nameOf } from './clipName'
import { parseCuts, serializeCuts } from './cutsFile'
import type { CutsDoc } from './types'

/** Compares documents ignoring the random ids. */
const withoutIds = (doc: CutsDoc) => ({
  ...doc,
  cuts: doc.cuts.map(({ id: _id, ...rest }) => rest),
})

describe('parseCuts', () => {
  it('reads a basic line', () => {
    const { doc, errors } = parseCuts('IMG_0012.MOV 0:03 0:11\n')
    expect(errors).toEqual([])
    expect(doc.cuts).toHaveLength(1)
    expect(doc.cuts[0]).toMatchObject({ file: 'IMG_0012.MOV', start: 3, end: 11 })
  })

  it('keeps spaces inside the filename and reads "end" as null', () => {
    const { doc, errors } = parseCuts('beach day 2.mov   12.5  end')
    expect(errors).toEqual([])
    expect(doc.cuts[0]).toMatchObject({ file: 'beach day 2.mov', start: 12.5, end: null })
  })

  it('accepts tabs and Windows (CRLF) line endings', () => {
    const { doc, errors } = parseCuts('a.mov\t0:01\t0:02\r\nb.mov 1 end\r\n')
    expect(errors).toEqual([])
    expect(doc.cuts.map((c) => c.file)).toEqual(['a.mov', 'b.mov'])
    expect(doc.cuts[1].end).toBeNull()
  })

  it('gives every cut a unique id', () => {
    const { doc } = parseCuts('a.mov 1 2\na.mov 1 2\n')
    expect(doc.cuts[0].id).not.toBe(doc.cuts[1].id)
  })

  it('turns comment lines directly above a cut into that cut\'s note', () => {
    const { doc } = parseCuts("# the river's on fire\n# (best shot)\na.mov 0:01 0:05\n\nb.mov 1 end\n")
    expect(doc.cuts[0].note).toBe("the river's on fire\n(best shot)")
    expect(doc.cuts[1].note).toBeUndefined()
  })

  it('accepts a comment with no space after the #', () => {
    expect(parseCuts('#nospace\na.mov 1 2').doc.cuts[0].note).toBe('nospace')
  })

  it('keeps comments after the last cut as trailing comments', () => {
    const { doc } = parseCuts('a.mov 0:01 0:05\n# cut 2 dropped\n# todo\n')
    expect(doc.trailingComments).toEqual(['cut 2 dropped', 'todo'])
  })

  it('ignores blank lines', () => {
    const { doc, errors } = parseCuts('\n\na.mov 1 2\n\n\n')
    expect(errors).toEqual([])
    expect(doc.cuts).toHaveLength(1)
  })

  it('reads an empty file as an empty document', () => {
    expect(parseCuts('')).toEqual({ doc: { cuts: [], trailingComments: [] }, errors: [] })
  })

  it('reports bad lines with their 1-based line number and still reads the good ones', () => {
    const { doc, errors } = parseCuts('good.mov 0:01 0:05\na.mov 0:01\nb.mov x y\nok.mov 1 end\n')
    expect(errors.map((e) => e.line)).toEqual([2, 3])
    for (const e of errors) expect(e.message).not.toBe('')
    expect(doc.cuts.map((c) => c.file)).toEqual(['good.mov', 'ok.mov'])
  })

  it.each(['a.mov 5 3', 'a.mov 5 5'])('rejects a cut that ends before it starts: %s', (line) => {
    const { doc, errors } = parseCuts(line)
    expect(doc.cuts).toEqual([])
    expect(errors.map((e) => e.line)).toEqual([1])
  })

  it('rejects a cut shorter than reel_maker.py accepts (it needs more than 0.05 s)', () => {
    expect(parseCuts('a.mov 5 5.04').errors).toHaveLength(1)
    expect(parseCuts('a.mov 5 5.2').errors).toEqual([])
  })
})

describe('serializeCuts', () => {
  it('writes one line per cut with the note above it and times as m:ss.cc', () => {
    const doc: CutsDoc = {
      cuts: [{ id: '1', file: 'beach day 2.mov', start: 12.5, end: null, note: 'why' }],
      trailingComments: ['bye'],
    }
    expect(serializeCuts(doc)).toBe('# why\nbeach day 2.mov 0:12.50 end\n# bye\n')
  })

  it('writes a multi-line note as one comment line per line', () => {
    const doc: CutsDoc = {
      cuts: [{ id: '1', file: 'a.mov', start: 1, end: 2.5, note: 'one\ntwo' }],
      trailingComments: [],
    }
    expect(serializeCuts(doc)).toBe('# one\n# two\na.mov 0:01.00 0:02.50\n')
  })

  it('writes an empty document as an empty string', () => {
    expect(serializeCuts({ cuts: [], trailingComments: [] })).toBe('')
  })

  it('round-trips: parsing what it wrote gives the same document (comments included)', () => {
    const text = "# hook\n# river's on fire\nIMG 1.MOV 0:03.20 0:08.75\nb.mov 1 end\n# trailing note\n"
    const first = parseCuts(text)
    const second = parseCuts(serializeCuts(first.doc))
    expect(second.errors).toEqual([])
    expect(withoutIds(second.doc)).toEqual(withoutIds(first.doc))
    expect(first.doc.cuts[0].note).toBe("hook\nriver's on fire")
  })
})

describe('matching reel_maker.py', () => {
  it('reads "end" as a start time as 0, like reel_maker.py', () => {
    const { doc, errors } = parseCuts('a.mov end 0:04')
    expect(errors).toEqual([])
    expect(doc.cuts[0]).toMatchObject({ start: 0, end: 4 })
  })

  it('reads .5 and 5. times', () => {
    const { doc, errors } = parseCuts('a.mov .5 5.')
    expect(errors).toEqual([])
    expect(doc.cuts[0]).toMatchObject({ start: 0.5, end: 5 })
  })
})

describe('keeping the file as Claude wrote it', () => {
  const claude = '#hook\r\nriver  day.mov\t1   0:12\r\n\r\n# boat\r\nboat.mov .5 end\r\n\r\n#todo: more sunset\r\n'

  it('writes an untouched file back byte for byte: CRLF, spacing, blank lines and comment style', () => {
    expect(serializeCuts(parseCuts(claude).doc)).toBe(claude)
  })

  it('keeps a file without a final newline that way', () => {
    const text = 'a.mov 1 2\nb.mov 3 4'
    expect(serializeCuts(parseCuts(text).doc)).toBe(text)
  })

  it('rewrites only the cut that changed, in the app format, keeping the line ending', () => {
    const { doc } = parseCuts(claude)
    const edited = { ...doc, cuts: [doc.cuts[0], { ...doc.cuts[1], start: 2 }] }
    expect(serializeCuts(edited)).toBe('#hook\r\nriver  day.mov\t1   0:12\r\n\r\n# boat\r\nboat.mov 0:02.00 end\r\n\r\n#todo: more sunset\r\n')
  })

  it('keeps a cut line whose times are written differently but mean the same', () => {
    const { doc } = parseCuts('a.mov 0:01 0:02\n')
    expect(serializeCuts({ ...doc, cuts: [{ ...doc.cuts[0] }] })).toBe('a.mov 0:01 0:02\n')
  })

  it('writes the comments again when the note changed', () => {
    const { doc } = parseCuts('#old\n\na.mov 1 2\n')
    expect(serializeCuts({ ...doc, cuts: [{ ...doc.cuts[0], note: 'new' }] })).toBe('# new\na.mov 1 2\n')
  })

  it('moves a cut together with its comments', () => {
    const { doc } = parseCuts('# A\na.mov 1 2\n# B\nb.mov 3 4\n')
    expect(serializeCuts({ ...doc, cuts: [doc.cuts[1], doc.cuts[0]] })).toBe('# B\nb.mov 3 4\n# A\na.mov 1 2\n')
  })
})

it('writes a time finer than hundredths in full, so changing one edge of a line leaves the other where it was', () => {
  const { doc } = parseCuts('a.mp4 8.502 9.191\n')
  const written = serializeCuts({ ...doc, cuts: [{ ...doc.cuts[0], end: 12 }] })
  expect(written).toBe('a.mp4 0:08.502 0:12.00\n')
  expect(parseCuts(written).doc.cuts[0].start).toBe(8.502)
})

describe('cut lines, as reel_maker.py reads them too', () => {
  it.each(shared.cases)('$name', ({ text, cuts }) => {
    const { doc, errors } = parseCuts(text)
    if (cuts === null) expect(errors).not.toEqual([])
    else expect([errors, doc.cuts.map((cut) => [nameOf(cut.file), cut.start, cut.end])]).toEqual([[], cuts])
  })

  it.each(['#1 take.mp4', ' a.mp4', 'my  clip.mp4', 'café #2.mp4'])('writes %j so that it reads back as the same clip', (file) => {
    const written = serializeCuts({ cuts: [{ id: '1', file, start: 1, end: 2 }], trailingComments: [] })
    const { doc, errors } = parseCuts(written)
    expect([errors, doc.cuts.map((cut) => cut.file)]).toEqual([[], [file]])
    expect(serializeCuts(doc)).toBe(written)
  })

  it('writes no byte-order mark back', () => {
    const { doc } = parseCuts('\ufeffa.mp4 1 2\n')
    expect(serializeCuts(doc)).toBe('a.mp4 1 2\n')
  })
})
