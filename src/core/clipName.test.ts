import { clipName } from './clipName'

describe('clipName', () => {
  it.each([
    ['a.mp4', 'a.mp4'],
    ['./a.mp4', 'a.mp4'],
    ['sub//./b.mp4', 'sub/b.mp4'],
    ['sub/../a.mp4', 'a.mp4'],
    ["it's #1 café.mp4", "it's #1 café.mp4"],
  ])('names %s as transcribe.py does: %s', (written, name) => {
    expect(clipName(written)).toBe(name)
  })

  it.each(['../a.mp4', 'sub/../../a.mp4', '/Users/x/a.mp4', '', '.'])('has no name for %j, which is not a file in the folder', (written) => {
    expect(clipName(written)).toBeNull()
  })
})
