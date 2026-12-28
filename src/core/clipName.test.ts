import shared from '../../assets/script/tests/clip_names.json'
import { clipName } from './clipName'

describe('clipName', () => {
  // shared with transcribe.py's clip_name
  it.each(shared.cases)('names %s as transcribe.py does: %s', (written, name) => {
    expect(clipName(written!)).toBe(name)
  })

  it.each(['', '.'])('has no name for %j, which is not a file in the folder', (written) => {
    expect(clipName(written)).toBeNull()
  })
})
