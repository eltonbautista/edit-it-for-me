import { parseTime } from './time'

/**
 * Reads the "cut at these moments of the song" box: times separated by commas, spaces or new lines,
 * each in seconds, mm:ss or hh:mm:ss ("0:12, 0:21.5, 40"). Throws an Error for anything unreadable
 * or out of order. An empty box gives [] (automatic).
 */
export function parseCutTimes(text: string): number[] {
  const words = text.split(/[\s,;]+/).filter((w) => w !== '')
  const times = words.map((word) => {
    const seconds = parseTime(word)
    if (seconds === null) throw new Error(`"${word}" is not a time`)
    return seconds
  })
  times.forEach((seconds, i) => {
    if (i > 0 && seconds <= times[i - 1]) throw new Error(`${words[i]} comes after ${words[i - 1]}: the times must go forward`)
  })
  return times
}

/** [12, 81.5] -> "0:12, 1:21.5": the compact form of what parseCutTimes reads. */
export function formatCutTimes(times: readonly number[]): string {
  return times
    .map((seconds) => {
      const minutes = Math.floor(seconds / 60)
      const rest = Math.round((seconds - minutes * 60) * 100) / 100
      const [whole, fraction] = String(rest).split('.')
      return `${minutes}:${whole.padStart(2, '0')}${fraction ? `.${fraction}` : ''}`
    })
    .join(', ')
}
