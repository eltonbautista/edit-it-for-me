/**
 * Reads a time the way reel_maker.py does: seconds, mm:ss or hh:mm:ss ("0:03.20", ".5" and "5." are fine).
 * Stricter than Python's float() on purpose: no signs, exponents or more than three parts.
 * Returns null for "end" (any case). Throws on anything else it can't read.
 */
export function parseTime(text: string): number | null {
  const s = text.trim()
  if (s.toLowerCase() === 'end') return null
  const parts = s.split(':')
  if (parts.length > 3 || !parts.every((p) => /^(\d+\.?\d*|\.\d+)$/.test(p))) {
    throw new Error(`Can't read the time "${text}"`)
  }
  return parts.reduce((total, p) => total * 60 + Number(p), 0)
}

/** Seconds -> "m:ss.cc", e.g. 3.2 -> "0:03.20". Rounds to hundredths first so 59.999 gives "1:00.00". */
export function formatTime(seconds: number, decimals = 2): string {
  const second = 10 ** decimals
  const units = Math.round(seconds * second)
  const minutes = Math.floor(units / (60 * second))
  const rest = (units % (60 * second)) / second
  return `${minutes}:${rest.toFixed(decimals).padStart(decimals + 3, '0')}`
}
