/** 48 -> "0:48", 125 -> "2:05" */
export function mmss(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
