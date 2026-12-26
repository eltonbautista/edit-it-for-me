import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { totalLength } from '../core/cutOps'
import { serializeCuts } from '../core/cutsFile'
import { NAME_CHARS, shortNameProblem, shortSettings } from '../core/shorts'
import type { Cut } from '../core/types'
import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'
import { mmss } from './mmss'

/** Which version of the edit is open, with its length and the files its render makes. Not there until there are shorts. */
export function VersionMenu() {
  const { state, openVersion, focusVersionRef } = useProject()
  const { version, shorts, doc, durations } = state
  const select = useRef<HTMLSelectElement>(null)
  // The project is drawn anew for each version, so the menu that was in use is gone: take the focus back.
  useEffect(() => {
    if (!focusVersionRef.current) return
    focusVersionRef.current = false
    select.current?.focus()
  }, [focusVersionRef])

  if (version === null && shorts.length === 0) return null
  const names = version !== null && !shorts.includes(version) ? [...shorts, version] : shorts
  return (
    <div className="versions">
      <label className="versions__pick">
        <span>Version</span>
        <select ref={select} value={version ?? ''} onChange={(event) => void openVersion(event.target.value || null)}>
          <option value="">Main video</option>
          {names.map((name) => (
            <option key={name} value={name}>Short: {name}</option>
          ))}
        </select>
      </label>
      <span className="versions__files">
        {mmss(totalLength(doc.cuts, durations))} · {versionFiles(version).render} · exports/{version ?? 'reel'}.srt, .vtt, .txt
      </span>
    </div>
  )
}

/** The box a new short is named in. `cuts` are the selected words as cuts; `on`, the edit they were taken from. */
export function ShortBox({ cuts, on, words, onClose }: { cuts: Cut[]; on: Cut[]; words: number; onClose(): void }) {
  const { state, dispatch, store, openVersion } = useProject()
  const [name, setName] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const problemId = useId()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!store || busy) return
    const wrong =
      on !== state.doc.cuts ? 'The script has changed since these words were selected. Cancel and select them again.'
        : shortNameProblem(name, state.shorts)
    setProblem(wrong)
    if (wrong) return
    setBusy(true)
    try {
      await store.createShort(name, serializeCuts({ cuts, trailingComments: [] }), shortSettings(state.settings))
      dispatch({ type: 'refreshed', shorts: await store.listShorts() })
    } catch (error) {
      setProblem(error instanceof Error || error instanceof DOMException ? error.message : String(error))
      setBusy(false)
      return
    }
    onClose()
    await openVersion(name)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose()
  }

  return (
    <form className="layer-edit" aria-label="Make a short" onSubmit={(event) => void submit(event)} onKeyDown={onKeyDown}>
      <p className="layer-edit__on">
        A short of {words === 1 ? '1 word' : `${words} words`}: 9:16 with captions, your other options copied, nothing
        cut for length. It is rendered to its own file.
      </p>
      <label>
        <span>Name</span>
        <input autoFocus value={name} maxLength={NAME_CHARS * 2} aria-invalid={problem !== null}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => {
            setName(event.target.value)
            setProblem(null)
          }} />
      </label>
      <div className="layer-edit__actions">
        <button type="submit" className="btn" disabled={busy}>Make the short</button>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
      </div>
      {problem && <p className="layer-edit__none" role="alert" id={problemId}>{problem}</p>}
    </form>
  )
}
