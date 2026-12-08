import { mmss } from './mmss'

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
