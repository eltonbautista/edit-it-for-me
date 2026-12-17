import { formatCutTimes, parseCutTimes } from './cutTimes'

describe('parseCutTimes', () => {
  it('reads times in any of the formats, separated by commas, spaces or lines', () => {
    expect(parseCutTimes('0:12, 0:21.5\n40  1:05;90')).toEqual([12, 21.5, 40, 65, 90])
  })

  it('treats an empty box as automatic', () => {
    expect(parseCutTimes('  \n ')).toEqual([])
  })

  it('refuses text that is not a time, naming it', () => {
    expect(() => parseCutTimes('0:12, soon')).toThrow(/soon/)
    expect(() => parseCutTimes('0:12, end')).toThrow(/end/)
  })

  it('refuses times that do not go forward', () => {
    expect(() => parseCutTimes('0:20, 0:12')).toThrow(/0:12 comes after 0:20/)
    expect(() => parseCutTimes('5, 5')).toThrow(/forward/)
  })
})

describe('formatCutTimes', () => {
  it('writes compact minutes:seconds and reads back as the same numbers', () => {
    expect(formatCutTimes([12, 21.5, 65, 600])).toBe('0:12, 0:21.5, 1:05, 10:00')
    expect(parseCutTimes(formatCutTimes([12, 21.5, 65, 600]))).toEqual([12, 21.5, 65, 600])
    expect(formatCutTimes([])).toBe('')
  })
})
