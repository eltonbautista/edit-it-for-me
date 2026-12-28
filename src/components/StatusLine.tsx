import { useEffect, useState } from 'react'
import { useProject } from '../state/useProject'

/** reel.py refreshes the time while it works, so a "working" this old means the command has gone. */
const STALE_MS = 10 * 60_000
const CLOCK_MS = 30_000

/** What the render command is doing, from status.json. */
export function StatusLine() {
  const { status } = useProject().state
  const working = status?.state === 'working'
  // The time is state because a command that has gone writes nothing: only the clock can redraw this.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!working) return
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(clock) // Vue's onUnmounted, and also run when `working` changes
  }, [working])

  if (!status) return null
  const stale = working && now - status.updated > STALE_MS
  const problem = stale || status.state === 'failed'
  return (
    <p className={`render-status${problem ? ' render-status--problem' : ''}`} role={problem ? 'alert' : 'status'}>
      {stale ? 'The render command may have stopped' : status.state === 'failed' ? `Render failed: ${status.message}` : status.message}
    </p>
  )
}
