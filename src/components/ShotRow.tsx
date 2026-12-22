import { useState } from 'react'
import type { DragEvent } from 'react'
import { cutLength } from '../core/cutOps'
import type { Warning } from '../core/cutOps'
import { durationOf } from '../core/clipName'
import { formatTime, parseTime } from '../core/time'
import type { Cut } from '../core/types'
import { useProject } from '../state/useProject'
import { SummaryNotes } from './SummaryNotes'

/** Drag data type for a cut's index, so drops of files or text from elsewhere are ignored. */
const CUT_DRAG_TYPE = 'application/x-edit-it-cut'

const WARNING_TEXT: Record<Warning['kind'], string> = {
  'unknown-clip': 'Clip not found in folder',
  'past-end': "Ends after the clip's end",
  'crosses-cap': 'Goes over the length cap',
}

/** A stable colour per file name, standing in for a thumbnail. */
function hueFor(file: string): number {
  return [...file].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7)
}

/**
 * A text box that edits a private draft and reports it on blur.
 * In Vue this is `v-model` on a local ref; in React the input is "controlled": its value always comes from state.
 * The parent gives it a `key` that includes the saved value, so when the saved value changes React
 * throws this instance away and builds a fresh one with a fresh draft (the way `:key` forces a re-mount in Vue).
 */
function TimeBox({ label, value, disabled, onCommit }: { label: string; value: string; disabled: boolean; onCommit: (text: string) => void }) {
  const [draft, setDraft] = useState(value)
  return (
    <div className="tbox">
      <small aria-hidden="true">{label}</small>
      <input
        aria-label={label}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          onCommit(draft)
          setDraft(value) // an invalid or rejected entry goes back to what is saved
        }}
        onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
      />
    </div>
  )
}

export interface ShotRowProps {
  cut: Cut
  index: number
  total: number
  warnings: Warning[]
  /** The browser could not decode this clip, so there is no preview to scrub. */
  previewFailed?: boolean
}

export function ShotRow({ cut, index, total, warnings, previewFailed = false }: ShotRowProps) {
  const { state, dispatch } = useProject()
  const [menuOpen, setMenuOpen] = useState(false)
  const { readOnly, selectedId } = state
  const duration = durationOf(state.durations, cut.file)
  const endAt = cut.end ?? duration
  const length = endAt === undefined ? null : endAt - cut.start

  const trim = (patch: { start?: number; end?: number | null }) =>
    dispatch({ type: 'edit', edit: { op: 'trim', index, patch } })
  const commitStart = (text: string) => {
    const seconds = safeParse(text)
    if (typeof seconds === 'number' && seconds !== cut.start) trim({ start: seconds })
  }
  const commitEnd = (text: string) => {
    const seconds = safeParse(text)
    if (seconds !== undefined && seconds !== cut.end) trim({ end: seconds })
  }
  const choose = (edit: Parameters<typeof dispatch>[0] & { type: 'edit' }) => {
    dispatch(edit)
    setMenuOpen(false)
  }

  const onDragStart = (event: DragEvent) => {
    event.dataTransfer.setData(CUT_DRAG_TYPE, String(index))
    event.dataTransfer.effectAllowed = 'move'
  }
  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    const data = event.dataTransfer.getData(CUT_DRAG_TYPE)
    if (data === '') return // not one of our rows: a file from Finder, some text
    const from = Number(data)
    if (Number.isInteger(from) && from !== index) dispatch({ type: 'edit', edit: { op: 'move', from, to: index } })
  }

  return (
    <li
      className={`shot${selectedId === cut.id ? ' shot--sel' : ''}`}
      draggable={!readOnly}
      aria-label={`Cut ${index + 1} of ${total}`}
      onDragStart={onDragStart}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <span className="shot__grip" aria-hidden="true">⠿</span>
      <div className="shot__thumb" style={{ background: `hsl(${hueFor(cut.file)} 45% 62%)` }}>
        <b>{index + 1}</b>
      </div>
      <div className="shot__info" onClick={() => dispatch({ type: 'select', id: cut.id })}>
        <h4>{cut.file}</h4>
        {cut.note && <p className="shot__note">{cut.note}</p>}
        {warnings.map((warning) => (
          <p key={warning.kind} className="shot__warn">{WARNING_TEXT[warning.kind]}</p>
        ))}
        {selectedId === cut.id && <SummaryNotes cut={cut} summary={state.summary} />}
        {previewFailed && <p className="shot__warn">Can't preview in this browser · times typed by hand</p>}
        {duration !== undefined && (
          <div className="shot__mini">
            <i style={{ left: `${(cut.start / duration) * 100}%`, width: `${Math.max(0, ((endAt ?? 0) - cut.start) / duration) * 100}%` }} />
          </div>
        )}
      </div>
      <div className="shot__times">
        <TimeBox key={`in-${cut.start}`} label="In" value={formatTime(cut.start)} disabled={readOnly} onCommit={commitStart} />
        →
        <TimeBox key={`out-${cut.end}`} label="Out" value={cut.end === null ? 'end' : formatTime(cut.end)} disabled={readOnly} onCommit={commitEnd} />
      </div>
      <span className="shot__dur">{length === null ? '—' : `${Math.max(0, cutLength(cut, duration ?? 0)).toFixed(1)}s`}</span>
      <div className="shot__more">
        <button type="button" aria-label={`Actions for cut ${index + 1}`} aria-haspopup="menu" disabled={readOnly} onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
        {menuOpen && (
          <div className="menu" role="menu">
            <button
              type="button"
              role="menuitem"
              disabled={endAt === undefined}
              onClick={() => endAt !== undefined && choose({ type: 'edit', edit: { op: 'split', index, at: (cut.start + endAt) / 2 } })}
            >Split</button>
            <button type="button" role="menuitem" onClick={() => choose({ type: 'edit', edit: { op: 'duplicate', index } })}>Duplicate</button>
            <button type="button" role="menuitem" onClick={() => choose({ type: 'edit', edit: { op: 'remove', index } })}>Delete</button>
          </div>
        )}
      </div>
    </li>
  )
}

/** Seconds, `null` for "end", or undefined when the text is not a time. */
function safeParse(text: string): number | null | undefined {
  try {
    return parseTime(text)
  } catch {
    return undefined
  }
}
