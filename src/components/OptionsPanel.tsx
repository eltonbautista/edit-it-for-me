import { useState } from 'react'
import type { ReelSettings } from '../core/types'
import { useProject } from '../state/useProject'

/** A number box with a private draft, committed on blur. Text that is not a number goes back to the saved value. */
function NumberBox({ label, value, step, onCommit }: { label: string; value: number; step?: number; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  return (
    <label className="opt">
      <span>{label}</span>
      <input
        className="opt__num"
        aria-label={label}
        inputMode="decimal"
        step={step}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const parsed = Number(draft)
          if (draft.trim() !== '' && Number.isFinite(parsed) && parsed !== value) onCommit(parsed)
          setDraft(String(value))
        }}
      />
    </label>
  )
}

const CAPS = ['none', '30', '60', '90']

export function OptionsPanel() {
  const { state, dispatch } = useProject()
  const { settings } = state
  const update = (patch: Partial<ReelSettings>) => dispatch({ type: 'setSettings', settings: { ...settings, ...patch } })

  return (
    <section className="opts">
      <div className="aside__head">Options</div>

      <label className="opt">
        <span>Fit</span>
        <select aria-label="Fit" value={settings.fit} onChange={(e) => update({ fit: e.target.value as ReelSettings['fit'] })}>
          <option value="crop">Crop to fill</option>
          <option value="blur">Blurred sides</option>
        </select>
      </label>

      <label className="opt">
        <span>Remove pauses</span>
        <input type="checkbox" checked={settings.removeSilence} onChange={(e) => update({ removeSilence: e.target.checked })} />
      </label>
      {settings.removeSilence && (
        <>
          <NumberBox key={`db-${settings.silenceDb}`} label="Silence threshold (dB)" value={settings.silenceDb} onCommit={(silenceDb) => update({ silenceDb })} />
          <NumberBox key={`min-${settings.minSilence}`} label="Shortest pause (s)" value={settings.minSilence} step={0.1} onCommit={(minSilence) => update({ minSilence })} />
        </>
      )}

      <MusicFile key={`music-${settings.music}`} value={settings.music} onCommit={(music) => update({ music })} />
      {settings.music && (
        <>
          <NumberBox key={`vol-${settings.musicVolume}`} label="Music volume" value={settings.musicVolume} step={0.05} onCommit={(musicVolume) => update({ musicVolume })} />
          <label className="opt">
            <span>Lower music under speech</span>
            <input type="checkbox" checked={settings.duck} onChange={(e) => update({ duck: e.target.checked })} />
          </label>
          <label className="opt">
            <span>Cut on the beat</span>
            <input type="checkbox" checked={settings.beatSync} onChange={(e) => update({ beatSync: e.target.checked })} />
          </label>
          <NumberBox key={`start-${settings.musicStart}`} label="Music starts at (s)" value={settings.musicStart} step={1} onCommit={(typed) => Math.max(0, typed) !== settings.musicStart && update({ musicStart: Math.max(0, typed) })} />
        </>
      )}

      <label className="opt">
        <span>Burn in captions</span>
        <input type="checkbox" checked={settings.captions} onChange={(e) => update({ captions: e.target.checked })} />
      </label>
      <label className="opt">
        <span>Keep faces in frame</span>
        <input type="checkbox" checked={settings.reframe} onChange={(e) => update({ reframe: e.target.checked })} />
      </label>
      <VoiceName key={`voice-${settings.voice}`} value={settings.voice} onCommit={(voice) => update({ voice })} />

      <label className="opt">
        <span>Even out loudness</span>
        <input type="checkbox" checked={settings.normalize} onChange={(e) => update({ normalize: e.target.checked })} />
      </label>

      <label className="opt">
        <span>Length cap</span>
        <select
          aria-label="Length cap"
          value={settings.maxLength === null ? 'none' : String(settings.maxLength)}
          onChange={(e) => update({ maxLength: e.target.value === 'none' ? null : Number(e.target.value) })}
        >
          {(settings.maxLength === null || CAPS.includes(String(settings.maxLength)) ? CAPS : [...CAPS, String(settings.maxLength)]).map((cap) => (
            <option key={cap} value={cap}>{cap === 'none' ? 'No cap' : `${cap} s`}</option>
          ))}
        </select>
      </label>
    </section>
  )
}

/** The music file, named relative to the project folder. Empty means no music. */
function MusicFile({ value, onCommit }: { value: string | null; onCommit: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? '')
  return (
    <label className="opt">
      <span>Music</span>
      <input
        className="opt__text"
        aria-label="Music file"
        placeholder="song.mp3 (in the folder)"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const next = draft.trim() === '' ? null : draft.trim()
          if (next !== value) onCommit(next)
        }}
      />
    </label>
  )
}

/** The macOS `say` voice used for narration.txt. Empty means the system voice. */
function VoiceName({ value, onCommit }: { value: string | null; onCommit: (value: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? '')
  return (
    <label className="opt">
      <span>Narration voice</span>
      <input
        className="opt__text"
        aria-label="Narration voice"
        placeholder="system voice"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          const next = draft.trim() === '' ? null : draft.trim()
          if (next !== value) onCommit(next)
        }}
      />
    </label>
  )
}
