/**
 * Calls `found` with the clip's length once the video knows it. A browser's own WebM recording says nowhere how long it
 * is: its video says Infinity until it has been sought past the end, which makes the browser find out.
 */
export function readLength(video: HTMLVideoElement, found: (seconds: number) => void): void {
  if (Number.isFinite(video.duration)) return found(video.duration)
  const known = () => {
    if (!Number.isFinite(video.duration)) return
    video.removeEventListener('durationchange', known)
    video.currentTime = 0
    found(video.duration)
  }
  video.addEventListener('durationchange', known)
  video.currentTime = Number.MAX_SAFE_INTEGER
}
