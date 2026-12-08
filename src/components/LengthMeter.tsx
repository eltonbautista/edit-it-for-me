/** 48 -> "0:48", 125 -> "2:05" */
function mmss(seconds: number): string {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** Reel length against the optional cap, e.g. "0:48 of 60s", or "0:48 of 40s · 8s over". */
export function LengthMeter({ total, max }: { total: number; max: number | null }) {
  if (max === null) return <div className="meter"><span>{mmss(total)}</span></div>
  const over = total - max
  return (
    <div className={`meter${over > 0 ? ' meter--over' : ''}`}>
      <span>{`${mmss(total)} of ${max}s${over > 0 ? ` · ${Math.round(over)}s over` : ''}`}</span>
      <div className="meter__bar"><i className="meter__fill" style={{ width: `${Math.min(100, (total / max) * 100)}%` }} /></div>
    </div>
  )
}
