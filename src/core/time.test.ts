import { formatTime, parseTime } from './time'

describe('parseTime', () => {
  it('reads plain seconds', () => expect(parseTime('12.5')).toBe(12.5))
  it('reads mm:ss', () => expect(parseTime('0:03')).toBe(3))
  it('reads mm:ss.cc as the app writes it', () => expect(parseTime('0:03.20')).toBe(3.2))
  it('reads hh:mm:ss.s', () => expect(parseTime('1:02:03.5')).toBe(3723.5))
  it('reads "end" in any case as null', () => {
    expect(parseTime('end')).toBeNull()
    expect(parseTime('END')).toBeNull()
  })
  it('reads ".5" and "5." like reel_maker.py (Python float) does', () => {
    expect(parseTime('.5')).toBe(0.5)
    expect(parseTime('5.')).toBe(5)
    expect(parseTime('0:.5')).toBe(0.5)
  })
  it('ignores surrounding whitespace', () => expect(parseTime(' 0:03 ')).toBe(3))
  it.each(['x', '', '-1', '1:2:3:4', '1::2', '0:-3', '1e3'])('throws on %j', (bad) => {
    expect(() => parseTime(bad)).toThrow()
  })
})

describe('formatTime', () => {
  it('writes m:ss.cc', () => {
    expect(formatTime(3.2)).toBe('0:03.20')
    expect(formatTime(75)).toBe('1:15.00')
    expect(formatTime(0)).toBe('0:00.00')
  })
  it('carries into the next minute instead of writing 60 seconds', () => {
    expect(formatTime(59.999)).toBe('1:00.00')
  })
  it('keeps counting minutes past an hour', () => expect(formatTime(3700)).toBe('61:40.00'))
  it('round-trips through parseTime', () => expect(parseTime(formatTime(14.5))).toBe(14.5))
})
