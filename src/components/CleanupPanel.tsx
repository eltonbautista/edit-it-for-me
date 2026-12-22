import { memo, useId, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, MouseEvent } from 'react'
import { applySuggestions, clipLength, findCleanups, secondsSaved, startsTicked } from '../core/cleanup'
import type { Suggestion, Take } from '../core/cleanup'
import { keepComments } from '../core/script'
import { useProject } from '../state/useProject'
import { mmss } from './mmss'

const GROUPS = [
  { kind: 'filler', title: 'Filler words' },
  { kind: 'repeat', title: 'Repeats' },
  { kind: 'pause', title: 'Long pauses' },
  { kind: 'retake', title: 'Retakes' },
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

/** A retake: the take to remove, with the tick, and under it the take that stays. Long ones are cut short by CSS only. */
const TakesRow = memo(function TakesRow({ id, gone, at, kept, keptAt, ticked }: { id: string; gone: string; at: string; kept: string; keptAt: string; ticked: boolean }) {
  const keptId = useId() // not from `id`: a clip's name may have spaces, which aria-describedby splits on
  return (
    <li className="clean__row clean__row--takes">
      <div className="clean__take">
        <label>
          <input type="checkbox" data-id={id} checked={ticked} onChange={() => {}} aria-describedby={keptId} />{' '}
          <span className="clean__text">Remove: {gone}</span> <span className="clean__at">{at}</span>
        </label>
        <button type="button" className="clean__play" data-play={id} data-take="removed" aria-label={`Play the take to remove, at ${at}`} title="Play the take to remove">▶</button>
      </div>
      <div className="clean__take">
        <p className="clean__kept" id={keptId}>
          <span className="clean__text">Keep: {kept}</span> <span className="clean__at">{keptAt}</span>
        </p>
        <button type="button" className="clean__play" data-play={id} data-take="kept" aria-label={`Play the take to keep, at ${keptAt}`} title="Play the take to keep">▶</button>
      </div>
    </li>
  )
})

/**
 * Filler words, repeats, long pauses and retakes, removed together. Nothing is saved: the list is worked out from the script, so
 * it follows every edit, undo and correction. Only the ticks the person changed are remembered, by suggestion id.
 */
export function CleanupPanel({ onPlay }: { onPlay(suggestion: Suggestion, take?: Take): void }) {
  const { state, dispatch } = useProject()
  const { doc, transcripts, durations, readOnly, conflict } = state
  const cuts = doc.cuts
  const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map())
  const panel = useRef<HTMLElement>(null)

  const found = useMemo(() => findCleanups(cuts, transcripts, durations), [cuts, transcripts, durations])
  /** Where each is in the edit, and for a retake where the take that stays is. */
  const places = useMemo(() => {
    const starts = [0]
    cuts.forEach((cut, i) => starts.push(starts[i] + Math.max(0, (cut.end ?? clipLength(cut.file, transcripts, durations)) - cut.start)))
    const place = ({ cutIndex, from }: { cutIndex: number; from: number }) => mmss(starts[cutIndex] + Math.max(0, from - cuts[cutIndex].start))
    return new Map(found.map((s) => [s.id, { at: place(s), keptAt: s.retake ? place(s.retake.kept) : '' }]))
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
    const button = (event.target as Element).closest('[data-play]')
    const suggestion = found.find((s) => s.id === button?.getAttribute('data-play'))
    if (!suggestion) return
    const { retake } = suggestion
    if (retake) onPlay(suggestion, button!.getAttribute('data-take') === 'kept' ? retake.kept : retake.removed)
    else onPlay(suggestion)
  }
  const apply = () => {
    dispatch({ type: 'edit', edit: { op: 'set', cuts: keepComments(cuts, applySuggestions(cuts, chosen)) } })
    panel.current?.focus() // the button may be off or gone now
  }

  return (
    <section className="clean" ref={panel} tabIndex={-1} aria-labelledby="clean-head">
      <div className="aside__head" id="clean-head">Clean-up</div>
      {found.length === 0 ? (
        <p className="clean__hint">No filler words, repeats, long pauses or retakes found.</p>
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
                    {group.map((s) => {
                      const { at, keptAt } = places.get(s.id)!
                      return s.retake
                        ? <TakesRow key={s.id} id={s.id} gone={s.label} at={at} kept={s.retake.kept.text} keptAt={keptAt} ticked={isTicked(s)} />
                        : <Row key={s.id} id={s.id} label={s.label} at={at} ticked={isTicked(s)} />
                    })}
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
