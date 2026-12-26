import { readLength } from './readLength'

/** A video that, like Chrome's with a browser's WebM recording, only learns its length once it is sought past the end. */
function recording(length: number) {
  const video = document.createElement('video')
  let duration = Infinity
  let time = 0
  Object.defineProperty(video, 'duration', { get: () => duration })
  Object.defineProperty(video, 'currentTime', {
    get: () => time,
    set: (to: number) => {
      time = Math.min(to, length)
      if (to < length) return
      duration = length
      video.dispatchEvent(new Event('durationchange'))
    },
  })
  return video
}

describe('readLength', () => {
  it('gives a length the video already has, without moving it', () => {
    const video = document.createElement('video')
    Object.defineProperty(video, 'duration', { value: 12 })
    const found = vi.fn()
    readLength(video, found)
    expect(found).toHaveBeenCalledExactlyOnceWith(12)
    expect(video.currentTime).toBe(0)
  })

  it('seeks past the end of a recording that says Infinity, then goes back to the start', () => {
    const video = recording(8.5)
    const found = vi.fn()
    readLength(video, found)
    expect(found).toHaveBeenCalledExactlyOnceWith(8.5)
    expect(video.currentTime).toBe(0)
    video.dispatchEvent(new Event('durationchange'))
    expect(found).toHaveBeenCalledOnce()
  })
})
