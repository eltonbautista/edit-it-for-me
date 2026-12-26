import { useMemo } from 'react'
import { totalLength, validateCuts } from '../core/cutOps'
import { nameOf } from '../core/clipName'
import { newId } from '../core/id'
import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'
import { LengthMeter } from './LengthMeter'
import { ShotRow } from './ShotRow'

export function ShotList() {
  const { state, dispatch } = useProject()
  const { doc, durations, settings, clips, readOnly } = state
  const total = totalLength(doc.cuts, durations)
  const warnings = useMemo(() => validateCuts(doc.cuts, durations, settings.maxLength, clips), [doc.cuts, durations, settings.maxLength, clips])
  const count = doc.cuts.length

  const addCut = () =>
    dispatch({ type: 'edit', edit: { op: 'add', cut: { id: newId(), file: clips[0], start: 0, end: null } } })

  return (
    <section className="board">
      <header className="board__head">
        <h2>Storyboard</h2>
        <span className="board__count">{count === 1 ? '1 cut' : `${count} cuts`}</span>
        <LengthMeter total={total} max={settings.maxLength} />
      </header>
      {count === 0 ? (
        <p className="board__empty">No cuts yet. Ask Claude to write {versionFiles(state.version).cuts} from the summary, or add one yourself.</p>
      ) : (
        <ul className="board__list">
          {doc.cuts.map((cut, index) => (
            <ShotRow key={cut.id} cut={cut} index={index} total={count} warnings={warnings.filter((w) => w.cutId === cut.id)} previewFailed={state.unplayable.includes(nameOf(cut.file))} />
          ))}
        </ul>
      )}
      <button type="button" className="board__add" disabled={readOnly || clips.length === 0} onClick={addCut}>+ Add a cut</button>
    </section>
  )
}
