import { messageOf } from './messageOf'

describe('messageOf', () => {
  it("gives an error's message, a DOMException's too", () => {
    expect(messageOf(new Error('broken'))).toBe('broken')
    expect(messageOf(new DOMException('gone', 'NotFoundError'))).toBe('gone')
  })

  it('gives anything else as text', () => {
    expect(messageOf('no reason given')).toBe('no reason given')
    expect(messageOf(null)).toBe('null')
  })
})
