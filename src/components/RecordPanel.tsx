import { useEffect, useRef, useState } from 'react'
import { newId } from '../core/id'
import { useRecorder } from '../hooks/useRecorder'
import type { Saved, Source } from '../hooks/useRecorder'
import { useProject } from '../state/useProject'
import { mmss } from './mmss'
import { Teleprompter } from './Teleprompter'

const SOURCES: [Source, string][] = [['camera', 'Camera'], ['screen', 'Screen'], ['both', 'Camera and screen']]

/** What is being recorded, muted so that the microphone does not hear itself. */
function Preview({ stream }: { stream: MediaStream }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (video.current) video.current.srcObject = stream
  }, [stream])
  return <video ref={video} className="record__preview" aria-label="What is being recorded" autoPlay muted playsInline />
}

/** How long the recording has been going. */
function Elapsed() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const from = performance.now()
    const timer = setInterval(() => setSeconds((performance.now() - from) / 1000), 500)
    return () => clearInterval(timer)
  }, [])
  return <span className="record__time">{mmss(seconds)}</span>
}

/**
 * Records the camera, the screen or both into the folder, and adds the clip to the end of the open edit. Of two, the
 * screen is the one that is cut, and the pair is set as cameras so that the render puts the camera in its corner.
 */
export function RecordPanel() {
  const { state, dispatch, store } = useProject()
  const { version, settings, settingsError, readOnly, conflict } = state
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState<Source>('camera')
  const [done, setDone] = useState('')
  const where = version === null ? 'the edit' : `the short "${version}"`
  const camerasSet = settings.angles.length > 1
  const openButton = useRef<HTMLButtonElement>(null)
  const chosen = useRef<HTMLInputElement>(null)
  /** The button that opened or closed the panel is gone with the change, so the focus is moved on. */
  const toggled = useRef(false)
  useEffect(() => {
    if (toggled.current) (open ? chosen.current : openButton.current)?.focus()
  }, [open])

  const onSaved = async (saved: Saved, failed: boolean) => {
    const names = [saved.screen, saved.camera].filter((name) => name !== undefined)
    const main = names[0]
    const said = [`Saved ${names.join(' and ')}`]
    if (readOnly) {
      said[0] += `. It was not added to ${where}, as its cut list has lines that can't be read.`
    } else {
      dispatch({ type: 'edit', edit: { op: 'add', cut: { id: newId(), file: main, start: 0, end: null } } })
      said[0] += ` and added ${names.length > 1 ? main : 'it'} to the end of ${where}.`
      if (conflict) said.push('Its cut list changed on disk: reloading that one leaves the recording out.')
    }
    // both or neither, and not from a recording that went wrong
    if (saved.screen && saved.camera && !failed) {
      if (camerasSet) said.push('Your cameras were left as they were: choose these two under Cameras to use them.')
      else if (settingsError) said.push('They were not set as cameras, as the settings file is not valid.')
      else {
        const angles = [saved.screen, saved.camera].map((file) => ({ file, speaker: null }))
        dispatch({ type: 'setSettings', settings: { ...settings, angles, angleLayout: 'corner' } })
        said.push('The two are set under Cameras, with the camera in a corner of the screen in the render.')
      }
    }
    setDone(said.join(' '))
    if (!store) return
    const named = state.doc.cuts.map((cut) => cut.file) // those in subfolders are only listed by name
    const [clips, media] = await Promise.all([store.listClips(named), store.listMedia(named)])
    dispatch({ type: 'refreshed', clips, media })
  }

  const recorder = useRecorder(store, (saved, failed) => void onSaved(saved, failed).catch(console.error))
  const { phase, preview, problem } = recorder.state
  const busy = phase === 'starting' || phase === 'recording' || phase === 'saving'
  const recording = phase === 'recording'

  const show = (next: Source) => {
    setSource(next)
    setDone('')
    void recorder.prepare(next)
  }

  return (
    <section className="opts" aria-labelledby="record-head">
      <div className="aside__head" id="record-head">Record</div>
      {!open && (
        <button ref={openButton} type="button" className="btn" aria-expanded={false}
          onClick={() => {
            toggled.current = true
            setOpen(true)
            show(source)
          }}>
          Record…
        </button>
      )}
      {/* hidden rather than removed, so that the teleprompter's text outlasts closing the panel */}
      <div className="record" hidden={!open}>
        <fieldset className="cameras" disabled={busy}>
          <legend>What to record</legend>
          {SOURCES.map(([value, name]) => (
            <label key={value} className="cameras__clip">
              <input ref={source === value ? chosen : undefined} type="radio" name="record-source" checked={source === value}
                onChange={() => show(value)} />
              <span>{name}</span>
            </label>
          ))}
        </fieldset>
        <p className="opt__hint">
          The new clip goes to the end of {where}, in this folder. The sound is your microphone's: the computer's own
          sound is not recorded.
        </p>
        {source === 'both' && (
          <p className="opt__hint">
            {camerasSet
              ? 'This project already has cameras set: they are left as they are, and the screen is added as footage.'
              : 'The screen is cut, and the render shows the camera in a corner of it.'}
          </p>
        )}
        {source !== 'camera' && settings.fit === 'crop' && settings.aspect !== '16:9' && (
          <p className="opt__hint">
            The reel fills a {settings.aspect} frame, so the sides of a screen are cut off. To show all of it, set Fit to
            Blurred sides or Shape to 16:9 under Look.
          </p>
        )}
        <p className="opt__hint">
          The file is filled in when you press Stop: if this tab closes or crashes first, the recording is lost.
        </p>
        {preview && <Preview stream={preview} />}
        <Teleprompter folder={state.storeName} recording={recording} />
        <div className="record__actions">
          {/* one button, never disabled, so that it keeps the focus; a second press while busy does nothing */}
          <button type="button" className="btn btn--primary" aria-disabled={phase === 'starting' || phase === 'saving'}
            onClick={() => {
              if (recording) return void recorder.stop()
              if (busy) return
              setDone('')
              void recorder.start({ source })
            }}>
            {recording || phase === 'saving' ? 'Stop recording' : 'Start recording'}
          </button>
          {phase === 'idle' && source !== 'screen' && (
            <button type="button" className="btn" onClick={() => show(source)}>Turn camera on</button>
          )}
          <button type="button" className="btn" disabled={busy}
            onClick={() => {
              recorder.release()
              setDone('')
              toggled.current = true
              setOpen(false)
            }}>
            Close
          </button>
          {recording && <Elapsed />}
        </div>
        <p className="opt__hint" role="status">
          {recording && <span aria-hidden="true">● </span>}
          {phase === 'starting' ? 'Starting…' : recording ? 'Recording' : phase === 'saving' ? 'Saving…' : done}
        </p>
        {problem && <p className="opt__problem" role="alert">{problem}</p>}
      </div>
    </section>
  )
}
