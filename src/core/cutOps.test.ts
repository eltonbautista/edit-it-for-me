import {
  capDelta,
  duplicateCut,
  moveCut,
  removeCut,
  splitCut,
  totalLength,
  trimCut,
  validateCuts,
} from './cutOps'
import type { Cut } from './types'

const cut = (over: Partial<Cut> = {}): Cut => ({ id: 'x', file: 'a.mov', start: 0, end: 10, ...over })
const durations = { 'a.mov': 21, 'b.mov': 30 }

describe('totalLength', () => {
  it('adds every cut, using the clip length for open-ended cuts', () => {
    const cuts = [cut({ start: 1, end: 4 }), cut({ file: 'b.mov', start: 2, end: null })]
    expect(totalLength(cuts, durations)).toBe(3 + 28)
  })
  it('counts a cut from an unknown clip as 0 seconds', () => {
    const cuts = [cut({ start: 1, end: 4 }), cut({ file: 'missing.mov', start: 0, end: 5 })]
    expect(totalLength(cuts, durations)).toBe(3)
  })
  it('is 0 for no cuts', () => expect(totalLength([], durations)).toBe(0))
  it("does not count the time past a clip's end", () => {
    expect(totalLength([cut({ start: 20, end: 30 }), cut({ start: 25, end: null })], durations)).toBe(1)
  })
})

describe('trimCut', () => {
  it('changes start and end and leaves other fields alone', () => {
    const original = cut({ id: 'k', note: 'why', start: 2, end: 10 })
    expect(trimCut(original, { start: 3, end: 8 }, 21)).toEqual({ ...original, start: 3, end: 8 })
  })
  it('does not mutate its input', () => {
    const original = cut({ start: 2, end: 10 })
    trimCut(original, { start: 3 }, 21)
    expect(original).toEqual(cut({ start: 2, end: 10 }))
  })
  it('clamps end to the clip length and start to 0', () => {
    expect(trimCut(cut(), { end: 99 }, 21).end).toBe(21)
    expect(trimCut(cut(), { start: -5 }, 21).start).toBe(0)
  })
  it('accepts null to mean "to the end of the clip"', () => {
    expect(trimCut(cut({ end: 10 }), { end: null }, 21).end).toBeNull()
  })
  it('keeps an open end when only the start changes', () => {
    expect(trimCut(cut({ start: 1, end: null }), { start: 4 }, 21)).toMatchObject({ start: 4, end: null })
  })
  it.each([
    ['start after end', { start: 9, end: 8 }],
    ['start equal to end', { start: 5, end: 5 }],
    ['a cut of 0.05 s or less', { start: 5, end: 5.05 }],
    ['a start past the end of the clip', { start: 25, end: null }],
  ])('throws a RangeError for %s', (_name, patch) => {
    expect(() => trimCut(cut(), patch, 21)).toThrow(RangeError)
  })
})

describe('moveCut', () => {
  const [a, b, c] = [cut({ id: 'a' }), cut({ id: 'b' }), cut({ id: 'c' })]
  it('moves a cut later', () => expect(moveCut([a, b, c], 0, 2)).toEqual([b, c, a]))
  it('moves a cut earlier', () => expect(moveCut([a, b, c], 2, 0)).toEqual([c, a, b]))
  it('returns an equal copy when from === to', () => {
    const input = [a, b, c]
    const result = moveCut(input, 1, 1)
    expect(result).toEqual(input)
    expect(result).not.toBe(input)
  })
  it('does not mutate its input', () => {
    const input = [a, b, c]
    moveCut(input, 0, 2)
    expect(input.map((x) => x.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('splitCut', () => {
  it('splits a cut at a source time into two touching cuts with different ids', () => {
    const cuts = [cut({ id: 'first' }), cut({ id: 'k', start: 2, end: 10, note: 'why' }), cut({ id: 'last' })]
    const result = splitCut(cuts, 1, 6, 21)
    expect(result).toHaveLength(4)
    expect(result[1]).toEqual({ id: 'k', file: 'a.mov', start: 2, end: 6, note: 'why' })
    expect(result[2]).toMatchObject({ file: 'a.mov', start: 6, end: 10 })
    expect(result[2].id).not.toBe('k')
    expect(result[0].id).toBe('first')
    expect(result[3].id).toBe('last')
  })
  it('splits an open-ended cut, keeping the second half open-ended', () => {
    const result = splitCut([cut({ start: 5, end: null })], 0, 9, 21)
    expect(result.map((c) => [c.start, c.end])).toEqual([[5, 9], [9, null]])
  })
  it.each([2, 10, 2.04, 9.96, 1, 11])('throws a RangeError when %s is not clearly inside the cut', (at) => {
    expect(() => splitCut([cut({ start: 2, end: 10 })], 0, at, 21)).toThrow(RangeError)
  })
  it('throws a RangeError when an open-ended cut is split at the end of the clip', () => {
    expect(() => splitCut([cut({ start: 5, end: null })], 0, 21, 21)).toThrow(RangeError)
  })
  it('does not mutate its input', () => {
    const input = [cut({ start: 2, end: 10 })]
    splitCut(input, 0, 6, 21)
    expect(input).toEqual([cut({ start: 2, end: 10 })])
  })
})

describe('duplicateCut', () => {
  it('inserts a copy right after the original with a new id', () => {
    const cuts = [cut({ id: 'a' }), cut({ id: 'b', start: 1, end: 4 })]
    const result = duplicateCut(cuts, 0)
    expect(result).toHaveLength(3)
    expect(result[0]).toEqual(cuts[0])
    expect(result[1]).toMatchObject({ file: 'a.mov', start: 0, end: 10 })
    expect(result[1].id).not.toBe('a')
    expect(result[2]).toEqual(cuts[1])
  })
})

describe('removeCut', () => {
  it('removes only that cut', () => {
    const cuts = [cut({ id: 'a' }), cut({ id: 'b' }), cut({ id: 'c' })]
    expect(removeCut(cuts, 1).map((c) => c.id)).toEqual(['a', 'c'])
    expect(cuts).toHaveLength(3)
  })
})

describe('index checks', () => {
  const cuts = [cut({ id: 'a' }), cut({ id: 'b' })]
  it.each([-1, 2, 1.5])('throws a RangeError for the invalid index %s', (i) => {
    expect(() => moveCut(cuts, i, 0)).toThrow(RangeError)
    expect(() => moveCut(cuts, 0, i)).toThrow(RangeError)
    expect(() => splitCut(cuts, i, 5, 21)).toThrow(RangeError)
    expect(() => duplicateCut(cuts, i)).toThrow(RangeError)
    expect(() => removeCut(cuts, i)).toThrow(RangeError)
  })
})

describe('capDelta', () => {
  it('is the spare time when under the cap', () => expect(capDelta(48, 60)).toBe(12))
  it('is negative when over the cap', () => expect(capDelta(72, 60)).toBe(-12))
  it('is null when there is no cap', () => expect(capDelta(48, null)).toBeNull())
})

describe('validateCuts', () => {
  it('is empty when everything is fine', () => {
    expect(validateCuts([cut({ end: 5 }), cut({ file: 'b.mov', end: null })], durations, null)).toEqual([])
  })
  it('flags a cut from a clip that is not in the folder', () => {
    const cuts = [cut({ id: 'm', file: 'missing.mov' })]
    expect(validateCuts(cuts, durations, null)).toEqual([{ cutId: 'm', kind: 'unknown-clip' }])
  })
  it('flags a cut that runs past the end of its clip, with 0.05 s of slack', () => {
    const cuts = [cut({ id: 'p', start: 5, end: 25 }), cut({ id: 'ok', start: 5, end: 21.04 })]
    expect(validateCuts(cuts, durations, null)).toEqual([{ cutId: 'p', kind: 'past-end' }])
  })
  it('flags an open-ended cut that starts after its clip ends', () => {
    const cuts = [cut({ id: 'p', start: 25, end: null })]
    expect(validateCuts(cuts, durations, null)).toEqual([{ cutId: 'p', kind: 'past-end' }])
  })
  it('flags only the first cut whose running total passes the cap', () => {
    const cuts = [
      cut({ id: 'c1', file: 'b.mov', start: 0, end: 30 }),
      cut({ id: 'c2', file: 'b.mov', start: 0, end: 20 }),
      cut({ id: 'c3', file: 'b.mov', start: 0, end: 15 }),
      cut({ id: 'c4', file: 'b.mov', start: 0, end: 5 }),
    ]
    expect(validateCuts(cuts, durations, 60)).toEqual([{ cutId: 'c3', kind: 'crosses-cap' }])
  })
  it("leaves the time past a clip's end out of the cap", () => {
    const cuts = [cut({ id: 'p', start: 0, end: 90 })]
    expect(validateCuts(cuts, durations, 60).map((w) => w.kind)).toEqual(['past-end'])
  })
  it('does not flag a total that lands exactly on the cap', () => {
    const cuts = [cut({ file: 'b.mov', start: 0, end: 30 }), cut({ file: 'b.mov', start: 0, end: 30 })]
    expect(validateCuts(cuts, durations, 60)).toEqual([])
  })
})

describe('validateCuts with the folder listing', () => {
  const cut = (file: string): Cut => ({ id: file, file, start: 0, end: 5 })

  it('flags a clip that is not in the folder even though a summary still knows its length', () => {
    const warnings = validateCuts([cut('gone.mp4')], { 'gone.mp4': 30 }, null, ['other.mp4'])
    expect(warnings).toEqual([{ cutId: 'gone.mp4', kind: 'unknown-clip' }])
  })

  it('does not flag a clip that is in the folder but whose length is unknown', () => {
    expect(validateCuts([cut('a.mp4')], {}, null, ['a.mp4'])).toEqual([])
  })
})

it.each(['__proto__', 'constructor'])('counts a clip named %s as not measured', (file) => {
  const cuts = [{ id: '1', file, start: 0, end: 1 }]
  expect(totalLength(cuts, {})).toBe(0)
  expect(validateCuts(cuts, {}, null)).toEqual([{ cutId: '1', kind: 'unknown-clip' }])
})

it('knows a clip however cuts.txt wrote it', () => {
  const cuts = [{ id: '1', file: './a.mp4', start: 0, end: 9 }]
  expect(validateCuts(cuts, { 'a.mp4': 6 }, null, ['a.mp4']).map((w) => w.kind)).toEqual(['past-end'])
  expect(totalLength(cuts, { 'a.mp4': 10 })).toBe(9)
})
