import { nameOf } from '../core/clipName'
import type { Cut, Summary } from '../core/types'
import { mmss } from './mmss'

/** What was said, and where the picture changes, inside this cut: the reason Claude picked it. */
export function SummaryNotes({ cut, summary }: { cut: Cut; summary: Summary | null }) {
  const clip = summary?.clips.find((c) => nameOf(c.file) === nameOf(cut.file))
  if (!clip) return null
  const end = cut.end ?? Infinity
  const inside = (seconds: number) => seconds >= cut.start && seconds < end
  const lines = clip.transcript.filter((line) => inside(line.start))
  const scenes = clip.scenes.filter(inside)
  if (lines.length === 0 && scenes.length === 0) return null

  return (
    <div className="notes">
      {lines.map((line) => (
        <p key={line.start} className="notes__line">{`${mmss(line.start)} "${line.text}"`}</p>
      ))}
      {scenes.length > 0 && <p className="notes__scenes">{`Scene changes: ${scenes.map(mmss).join(' ')}`}</p>}
    </div>
  )
}
