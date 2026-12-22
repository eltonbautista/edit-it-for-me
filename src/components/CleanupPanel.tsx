import { memo, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent } from 'react'
import { applySuggestions, clipLength, findCleanups, secondsSaved, startsTicked } from '../core/cleanup'
import type { Suggestion } from '../core/cleanup'
import { keepComments } from '../core/script'
import { useProject } from '../state/useProject'
import { mmss } from './mmss'

const GROUPS = [
  { kind: 'filler', title: 'Filler words' },
  { kind: 'repeat', title: 'Repeats' },
  { kind: 'pause', title: 'Long pauses' },
] as const

/** One suggestion. memo: with a thousand of them, a tick redraws only its own row. */
const Row = memo(function Row({ id, label, at, ticked }: { id: string; label: string; at: string; ticked: boolean }) {
  return (
    <li className="clean__row">
      <label>
        <input type="checkbox" data-id={id} checked={ticked} onChange={() => {}} /> <span className="clean__label">{label}</span>{' '}
        <span className="clean__at">{at}</span>
      </label>
      <button type="button" className="clean__play" data-play={id} aria-label={`Play ${label} at ${at}`} title="Play">▶</button>
    </li>
  )
})

/**
 * Filler words, repeats and long pauses, removed together. Nothing is saved: the list is worked out from the script, so
 * it follows every edit, undo and correction. Only the ticks the person changed are remembered, by suggestion id.
 */
export function CleanupPanel({ onPlay }: { onPlay(suggestion: Suggestion): void }) {
  const { state, dispatch } = useProject()
  const { doc, transcripts, durations, readOnly, conflict } = state
  const cuts = doc.cuts
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map())
  const panel = useRef<HTMLElement>(null)

  const found = useMemo(() => findCleanups(cuts, transcripts, durations), [cuts, transcripts, durations])
  /** Where each is in the edit. */
  const places = useMemo(() => {
    const starts = [0]
    cuts.forEach((cut, i) => starts.push(starts[i] + Math.max(0, (cut.end ?? clipLength(cut.file, transcripts, durations)) - cut.start)))
    return new Map(found.map((s) => [s.id, mmss(starts[s.cutIndex] + Math.max(0, s.from - cuts[s.cutIndex].start))]))
  }, [found, cuts, transcripts, durations])
  const isTicked = (s: Suggestion) => changed.get(s.id) ?? startsTicked(s)
  const chosen = found.filter(isTicked)
  const saved = secondsSaved(cuts, chosen, transcripts, durations)

  if (Object.keys(transcripts).length === 0) return null

  // the list handles its rows' events, so rows need no callbacks of their own
  const onTick = (event: ChangeEvent<HTMLElement>) => {
    const box = event.target as unknown as HTMLInputElement
    setChanged((before) => new Map(before).set(box.dataset.id!, box.checked))
  }
  const onClick = (event: MouseEvent<HTMLElement>) => {
    const id = (event.target as Element).closest('[data-play]')?.getAttribute('data-play')
    const suggestion = found.find((s) => s.id === id)
    if (suggestion) onPlay(suggestion)
  }
  const apply = () => {
    dispatch({ type: 'edit', edit: { op: 'set', cuts: keepComments(cuts, applySuggestions(cuts, chosen)) } })
    panel.current?.focus() // the button may be off or gone now
  }

  return (
    <section className="clean" ref={panel} tabIndex={-1} aria-labelledby="clean-head">
      <div className="aside__head" id="clean-head">Clean-up</div>
      {found.length === 0 ? (
        <p className="clean__hint">No filler words, repeats or long pauses found.</p>
      ) : (
        <>
          <p className="clean__hint" aria-live="polite">{chosen.length} of {found.length} ticked, saving {saved.toFixed(1)} s</p>
          <div className="clean__list" onChange={onTick} onClick={onClick}>
            {GROUPS.map(({ kind, title }) => {
              const group = found.filter((s) => s.kind === kind)
              return group.length === 0 ? null : (
                <fieldset key={kind} className="clean__group">
                  <legend>{title} ({group.length})</legend>
                  <ul>
                    {group.map((s) => <Row key={s.id} id={s.id} label={s.label} at={places.get(s.id)!} ticked={isTicked(s)} />)}
                  </ul>
                </fieldset>
              )
            })}
          </div>
          <button type="button" className="btn btn--primary" disabled={readOnly || conflict !== null || chosen.length === 0} onClick={apply}>
            Remove ticked
          </button>
        </>
      )}
    </section>
  )
}
