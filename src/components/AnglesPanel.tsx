import { useState } from 'react'
import { nameOf } from '../core/clipName'
import { clearNames, MAX_CAMERAS, speakersIn, suggestMain } from '../core/cameras'
import { lookup } from '../core/lookup'
import type { CameraAngle, ReelSettings } from '../core/types'
import { useProject } from '../state/useProject'

/** The list with that camera first, as the main one; as it was when it is not there. */
const first = (angles: CameraAngle[], main: string) =>
  [...angles].sort((a, b) => Number(nameOf(b.file) === main) - Number(nameOf(a.file) === main))

/**
 * Says which clips recorded one conversation, so the render cuts between them. It is saved with the other options.
 * Fewer than two cameras is not something the settings hold: what was chosen is kept here until there are two.
 */
export function AnglesPanel() {
  const { state, dispatch } = useProject()
  const { settings, clips, transcripts, durations, settingsError } = state
  const cuts = state.doc.cuts
  const on = settings.angles.length > 1
  const [few, setFew] = useState<CameraAngle[]>(() => (on ? [] : settings.angles))
  /** What was chosen before a camera was unticked: who was on each, and which was the main one. */
  const [known, setKnown] = useState<ReadonlyMap<string, string | null>>(new Map())
  const [picked, setPicked] = useState<string | null>(null)
  /** Who was on each camera while a clip was the main one, so that changing back restores it. */
  const [namedIn, setNamedIn] = useState<ReadonlyMap<string, ReadonlyMap<string, string | null>>>(new Map())
  /** What the last change of main camera cleared, in words. */
  const [cleared, setCleared] = useState('')

  const ticked = on ? settings.angles : few
  const chosen = ticked.map((angle) => nameOf(angle.file))
  const inFolder = clips.map(nameOf)
  const files = [...new Set([...inFolder, ...chosen])]
  if (files.length < 2) return null

  const update = (patch: Partial<ReelSettings>) => dispatch({ type: 'setSettings', settings: { ...settings, ...patch } })
  /** `next`, with its speakers read in its main clip's script when that is no longer `from`, the one they are from. */
  const renamed = (next: CameraAngle[], from: string | null) => {
    const to = nameOf(next[0].file)
    if (from === null || to === from) return next
    const before = namedIn.get(to)
    const read = clearNames(next, lookup(transcripts, to))
    const result = next.map((angle, i) => {
      const speaker = before?.get(nameOf(angle.file))
      return speaker === undefined ? read[i] : { ...angle, speaker }
    })
    setNamedIn(new Map(namedIn).set(from, new Map(ticked.map((angle) => [nameOf(angle.file), angle.speaker]))))
    setKnown(new Map(result.map((angle) => [nameOf(angle.file), angle.speaker])))
    const lost = next.filter((angle, i) => angle.speaker !== null && result[i].speaker === null)
    if (lost.length) {
      const list = lost.map((angle) => `${nameOf(angle.file)} (${angle.speaker})`).join(' and ')
      setCleared(`Cleared who is on ${list}: those names were from ${from}'s script.`)
    }
    return result
  }
  const save = (next: CameraAngle[]) => {
    setCleared('')
    if (next.length > 1) return update({ angles: renamed(next, on ? chosen[0] : picked) })
    setFew(next)
    if (on) update({ angles: [] })
  }
  const tick = (file: string, wanted: boolean) => {
    const speakers = new Map([...known, ...ticked.map((angle) => [nameOf(angle.file), angle.speaker] as const)])
    setKnown(speakers)
    if (on) setPicked(chosen[0])
    if (!wanted) return save(ticked.filter((angle) => nameOf(angle.file) !== file))
    const next = [...ticked, { file, speaker: speakers.get(file) ?? null }]
    if (on || next.length < 2) return save(next)
    const names = next.map((angle) => nameOf(angle.file))
    save(first(next, picked !== null && names.includes(picked) ? picked : suggestMain(names, cuts, durations)))
  }

  const main = chosen[0]
  const transcript = on ? lookup(transcripts, main) : undefined
  const speakers = transcript ? speakersIn(transcript) : []
  const named = ticked.flatMap((angle) => angle.speaker ?? [])
  const unknown = transcript ? [...new Set(named.filter((name) => !speakers.includes(name)))] : []
  const twice = [...new Set(named.filter((name, i) => named.indexOf(name) !== i))]
  const inEdit = new Set(cuts.map((cut) => nameOf(cut.file)))
  const asFootage = on ? chosen.slice(1).filter((file) => inEdit.has(file)) : []

  return (
    <section className="opts" aria-labelledby="cameras-head">
      <div className="aside__head" id="cameras-head">Cameras</div>
      <p className="opt__hint">
        If several cameras recorded the same conversation, each with its own sound, tick them: the render lines them up by
        that sound and cuts between them. Camera changes show after rendering; the preview shows the main camera.
      </p>
      <fieldset className="cameras" disabled={settingsError !== null}>
        <legend>Recorded together</legend>
        {files.map((file) => (
          <label key={file} className="cameras__clip">
            <input type="checkbox" checked={chosen.includes(file)} disabled={!chosen.includes(file) && chosen.length >= MAX_CAMERAS}
              onChange={(event) => tick(file, event.target.checked)} />
            <span>{file}{!inFolder.includes(file) && ' (missing)'}</span>
          </label>
        ))}
        {chosen.length >= MAX_CAMERAS && <p className="opt__hint">Four cameras at most.</p>}

        {on && (
          <>
            <label className="opt">
              <span>Main camera</span>
              <select aria-label="Main camera" value={main}
                onChange={(event) => {
                  setPicked(event.target.value)
                  save(first(settings.angles, event.target.value))
                }}>
                {chosen.map((file) => <option key={file} value={file}>{file}</option>)}
              </select>
            </label>
            {cuts.length > 0 && !inEdit.has(main) && (
              <p className="opt__problem">The edit has nothing from {main}, the main camera. Choose the clip the edit is cut from.</p>
            )}
            {asFootage.length > 0 && (
              <p className="opt__problem">
                {asFootage.join(' and ')} {asFootage.length > 1 ? 'are' : 'is'} in the edit too: those parts are shown as footage of their own.
              </p>
            )}

            {ticked.map((angle) => {
              const file = nameOf(angle.file)
              return (
                <label key={file} className="opt">
                  <span>Who is on {file}</span>
                  <select aria-label={`Who is on ${file}`} value={angle.speaker ?? ''}
                    onChange={(event) =>
                      save(settings.angles.map((a) => (a === angle ? { ...a, speaker: event.target.value || null } : a)))}>
                    <option value="">Nobody chosen</option>
                    {speakers.map((name) => <option key={name} value={name}>{name}</option>)}
                    {angle.speaker !== null && !speakers.includes(angle.speaker) && <option value={angle.speaker}>{angle.speaker}</option>}
                  </select>
                </label>
              )
            })}
            <p className="opt__hint">
              {transcript ? `The names are those in ${main}'s script.` : `The speakers can be chosen once ${main} is transcribed.`}
            </p>
            {cleared && <p className="opt__problem" role="status">{cleared}</p>}
            {unknown.map((name) => <p key={name} className="opt__problem">No word in {main} is by {name}.</p>)}
            {twice.map((name) => <p key={name} className="opt__problem">Two cameras show {name}: only the first is used for them.</p>)}

            <label className="opt">
              <span>Layout</span>
              <select aria-label="Layout" value={settings.angleLayout}
                onChange={(event) => update({ angleLayout: event.target.value as ReelSettings['angleLayout'] })}>
                <option value="auto">Automatic</option>
                <option value="speaker">Whoever talks</option>
                <option value="split">Both at once</option>
                <option value="corner">Second one in a corner</option>
              </select>
            </label>
            <p className="opt__hint">
              Automatic follows whoever talks, with both at once in quick exchanges and a look at the listener in long
              answers. Split and corner use the first two cameras: {main} and {chosen[1]}.
            </p>
          </>
        )}
      </fieldset>
    </section>
  )
}
