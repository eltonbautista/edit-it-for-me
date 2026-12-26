import { useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import { cutSeconds } from '../core/playback'
import type { Warning } from '../core/cutOps'
import { durationOf } from '../core/clipName'
import { formatTime, parseTime } from '../core/time'
import type { Cut } from '../core/types'
import { useProject } from '../state/useProject'
import { DraftBox } from './DraftBox'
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

function TimeBox({ label, value, disabled, onCommit }: { label: string; value: string; disabled: boolean; onCommit: (text: string) => void }) {
  return (
    <div className="tbox">
      <small aria-hidden="true">{label}</small>
      <DraftBox aria-label={label} value={value} disabled={disabled} onCommit={onCommit} />
    </div>
  )
}

interface ShotRowProps {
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
  const length = cutSeconds(cut, state.durations)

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
  const row = useRef<HTMLLIElement>(null)
  const grip = useRef<HTMLButtonElement>(null)
  const actions = useRef<HTMLButtonElement>(null)
  /** Set by a move from the keyboard: React may take the row out to put it elsewhere, and the focus would be lost. */
  const moved = useRef(false)
  useLayoutEffect(() => {
    if (!moved.current) return
    moved.current = false
    grip.current?.focus()
  }, [index])

  /** The focus goes back to this row's button, or for a row about to go to a neighbour's. */
  const choose = (edit: Parameters<typeof dispatch>[0] & { type: 'edit' }) => {
    if (edit.edit.op === 'remove') {
      const next = row.current?.nextElementSibling ?? row.current?.previousElementSibling
      const target = next?.querySelector<HTMLElement>('.shot__more button') ?? row.current?.closest('.board')?.querySelector<HTMLElement>('.board__add')
      target?.focus()
    } else actions.current?.focus()
    dispatch(edit)
    setMenuOpen(false)
  }
  const onGripKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault() // no scrolling
    const to = index + (event.key === 'ArrowUp' ? -1 : 1)
    if (to < 0 || to >= total) return
    moved.current = true
    dispatch({ type: 'edit', edit: { op: 'move', from: index, to } })
  }
  const onMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      setMenuOpen(false)
      actions.current?.focus()
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
      const at = items.indexOf(document.activeElement as HTMLButtonElement)
      items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
  }

  const onDragStart = (event: DragEvent) => {
    event.dataTransfer.setData(CUT_DRAG_TYPE, String(index))
    event.dataTransfer.effectAllowed = 'move'
    if (row.current) event.dataTransfer.setDragImage?.(row.current, 0, 0) // the row follows the pointer, not the grip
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
      ref={row}
      aria-label={`Cut ${index + 1} of ${total}`}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      {/* only the grip drags, so that text can be selected in the time boxes */}
      <button ref={grip} type="button" className="shot__grip" draggable={!readOnly} disabled={readOnly}
        aria-label={`Move cut ${index + 1}`} title="Drag, or press the up and down arrows" onDragStart={onDragStart} onKeyDown={onGripKey}>⠿</button>
      <div className="shot__thumb" style={{ background: `hsl(${hueFor(cut.file)} 45% 62%)` }}>
        <b>{index + 1}</b>
      </div>
      <div className="shot__info" onClick={() => dispatch({ type: 'select', id: cut.id })}>
        {/* a click on it reaches the handler above, so the keyboard can select the row too */}
        <h4><button type="button" className="shot__name" aria-label={`Select cut ${index + 1}, ${cut.file}`} aria-pressed={selectedId === cut.id}>{cut.file}</button></h4>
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
        <TimeBox label="In" value={formatTime(cut.start)} disabled={readOnly} onCommit={commitStart} />
        →
        <TimeBox label="Out" value={cut.end === null ? 'end' : formatTime(cut.end)} disabled={readOnly} onCommit={commitEnd} />
      </div>
      <span className="shot__dur">{length === undefined ? '—' : `${Math.max(0, length).toFixed(1)}s`}</span>
      <div className="shot__more">
        <button ref={actions} type="button" aria-label={`Actions for cut ${index + 1}`} aria-haspopup="menu" disabled={readOnly} onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
        {menuOpen && (
          <div className="menu" role="menu" onKeyDown={onMenuKey}>
            <button
              type="button"
              role="menuitem"
              autoFocus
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
