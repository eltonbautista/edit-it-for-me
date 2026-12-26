import { useState } from 'react'
import { nameOf } from '../core/clipName'
import { formatCutTimes, parseCutTimes } from '../core/cutTimes'
import { isPicture } from '../core/layers'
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

/** A text box with a private draft, committed on blur. Empty means "none" (null). */
function TextBox({ label, name = label, placeholder, value, check, onCommit }: {
  label: string
  /** The accessible name, when the visible label is shorter. */
  name?: string
  placeholder: string
  value: string | null
  /** Says what is wrong with a text; such a text is not saved. */
  check?: (text: string) => string | null
  onCommit: (value: string | null) => void
}) {
  const [draft, setDraft] = useState(value ?? '')
  const [problem, setProblem] = useState(() => check?.(value ?? '') ?? null)
  return (
    <label className="opt">
      <span>{label}</span>
      <input
        className="opt__text"
        aria-label={name}
        placeholder={placeholder}
        value={draft}
        aria-invalid={problem !== null}
        onChange={(event) => {
          setDraft(event.target.value)
          setProblem(null)
        }}
        onBlur={() => {
          const next = draft.trim() === '' ? null : draft.trim()
          const wrong = check?.(draft) ?? null
          setProblem(wrong)
          if (wrong === null && next !== value) onCommit(next)
        }}
      />
      {problem && <span className="opt__problem" role="alert">{problem}</span>}
    </label>
  )
}

/** The same rule as settings.py: Whisper knows languages by code, not by name. */
const languageProblem = (text: string) =>
  /^\s*([a-z]{2,3})?\s*$/i.test(text) ? null : 'Write a short code such as en or fr, or leave it empty.'

const CAPS = ['none', '30', '60', '90']
const SPEAKERS = [1, 2, 3, 4, 5, 6]
/** What "A colour" starts as; the colour box beside it changes it. */
const COLOUR = '#1f3a5f'

/** The options of one group of the side column. */
export function OptionsPanel({ part }: { part: 'cleanup' | 'look' | 'sound' | 'export' }) {
  const { state, dispatch } = useProject()
  const { settings } = state
  const update = (patch: Partial<ReelSettings>) => dispatch({ type: 'setSettings', settings: { ...settings, ...patch } })
  const { background } = settings
  const colour = background !== null && /^#[0-9a-f]{6}$/i.test(background) ? background : null
  const pictures = state.media.filter(isPicture)
  const gone = background !== null && background !== 'blur' && colour === null && !pictures.includes(nameOf(background))

  return (
    <section className="opts">
      {part === 'cleanup' && (
        <>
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
        </>
      )}
      {part === 'look' && (
        <>
          <label className="opt">
            <span>Shape</span>
            <select aria-label="Shape" value={settings.aspect} onChange={(e) => update({ aspect: e.target.value as ReelSettings['aspect'] })}>
              <option value="9:16">9:16 (vertical)</option>
              <option value="16:9">16:9 (wide)</option>
              <option value="1:1">1:1 (square)</option>
              <option value="4:5">4:5 (portrait)</option>
            </select>
          </label>

          <label className="opt">
            <span>Fit</span>
            <select aria-label="Fit" value={settings.fit} onChange={(e) => update({ fit: e.target.value as ReelSettings['fit'] })}>
              <option value="crop">Crop to fill</option>
              <option value="blur">Blurred sides</option>
            </select>
          </label>

          <label className="opt">
            <span>Burn in captions</span>
            <input type="checkbox" checked={settings.captions} onChange={(e) => update({ captions: e.target.checked })} />
          </label>
          {settings.captions && (
            <>
              <label className="opt">
                <span>Caption style</span>
                <select aria-label="Caption style" value={settings.captionStyle} onChange={(e) => update({ captionStyle: e.target.value as ReelSettings['captionStyle'] })}>
                  <option value="outline">Outline</option>
                  <option value="box">Box</option>
                  <option value="highlight">Highlight each word</option>
                </select>
              </label>
              <label className="opt">
                <span>Caption position</span>
                <select aria-label="Caption position" value={settings.captionPosition} onChange={(e) => update({ captionPosition: e.target.value as ReelSettings['captionPosition'] })}>
                  <option value="bottom">Bottom</option>
                  <option value="middle">Middle</option>
                  <option value="top">Top</option>
                </select>
              </label>
              <label className="opt">
                <span>Highlight colour</span>
                <input type="color" aria-label="Highlight colour" value={settings.captionColor} onChange={(e) => update({ captionColor: e.target.value })} />
              </label>
            </>
          )}
          <label className="opt">
            <span>Keep faces in frame</span>
            <input type="checkbox" checked={settings.reframe} onChange={(e) => update({ reframe: e.target.checked })} />
          </label>

          <label className="opt">
            <span>Background</span>
            <select
              aria-label="Background"
              aria-describedby="background-hint"
              value={background ?? ''}
              onChange={(e) => update({ background: e.target.value || null })}
            >
              <option value="">Keep it</option>
              <option value="blur">Blur it</option>
              <option value={colour ?? COLOUR}>A colour</option>
              {(pictures.length > 0 || gone) && (
                <optgroup label="A picture">
                  {gone && <option value={background}>{background} (missing)</option>}
                  {pictures.map((file) => (
                    <option key={file} value={background !== null && nameOf(background) === file ? background : file}>{file}</option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
          {colour && (
            <label className="opt">
              <span>Background colour</span>
              <input type="color" aria-label="Background colour" value={colour.toLowerCase()} onChange={(e) => update({ background: e.target.value })} />
            </label>
          )}
          <p className="opt__hint" id="background-hint">
            Cuts the people out of your footage. You see it after rendering, not in the preview, and edges around hair can be
            rough. Slow the first time: about 20 seconds more for each minute of 1080p footage.
            {pictures.length === 0 && ' To use a picture of your own, put it in the folder.'}
          </p>
        </>
      )}
      {part === 'sound' && (
        <>
          <TextBox key={`lang-${settings.language}`} label="Language" placeholder="automatic, or en, fr, ..." value={settings.language} check={languageProblem} onCommit={(language) => update({ language: language?.toLowerCase() ?? null })} />

          <label className="opt">
            <span>Speakers</span>
            <select
              aria-label="Speakers"
              aria-describedby="speakers-hint"
              value={settings.speakers ?? 'auto'}
              onChange={(e) => update({ speakers: e.target.value === 'auto' ? null : Number(e.target.value) })}
            >
              <option value="auto">Work it out</option>
              {(settings.speakers === null || SPEAKERS.includes(settings.speakers) ? SPEAKERS : [...SPEAKERS, settings.speakers]).map((n) => (
                <option key={n} value={n}>{n === 1 ? 'Off' : n}</option>
              ))}
            </select>
          </label>
          <p className="opt__hint" id="speakers-hint">Used when a clip is first transcribed.</p>

          <TextBox key={`music-${settings.music}`} label="Music" name="Music file" placeholder="song.mp3 (in the folder)" value={settings.music} onCommit={(music) => update({ music })} />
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
              <CutTimes key={`cuts-${settings.cutTimes.join(',')}`} value={settings.cutTimes} onCommit={(cutTimes) => update({ cutTimes })} />
              <NumberBox key={`start-${settings.musicStart}`} label="Music starts at (s)" value={settings.musicStart} step={1} onCommit={(typed) => Math.max(0, typed) !== settings.musicStart && update({ musicStart: Math.max(0, typed) })} />
            </>
          )}

          <TextBox key={`voice-${settings.voice}`} label="Narration voice" placeholder="system voice" value={settings.voice} onCommit={(voice) => update({ voice })} />
          <TextBox key={`voiceover-${settings.voiceover}`} label="Voiceover file" placeholder="me.m4a (in the folder)" value={settings.voiceover} onCommit={(voiceover) => update({ voiceover })} />
          {settings.voiceover && (
            <NumberBox key={`vostart-${settings.voiceoverStart}`} label="Voiceover starts at (s)" value={settings.voiceoverStart} step={0.5} onCommit={(typed) => Math.max(0, typed) !== settings.voiceoverStart && update({ voiceoverStart: Math.max(0, typed) })} />
          )}

          <label className="opt">
            <span>Studio Sound</span>
            <input type="checkbox" aria-describedby="studio-hint" checked={settings.studioSound} onChange={(e) => update({ studioSound: e.target.checked })} />
          </label>
          <p className="opt__hint" id="studio-hint">Cleans up voices. You hear it after rendering, not in the preview.</p>

          <label className="opt">
            <span>Even out loudness</span>
            <input type="checkbox" checked={settings.normalize} onChange={(e) => update({ normalize: e.target.checked })} />
          </label>
        </>
      )}
      {part === 'export' && (
        <>
          <label className="opt">
            <span>First cut</span>
            <select aria-label="First cut" value={settings.firstCut} onChange={(e) => update({ firstCut: e.target.value as ReelSettings['firstCut'] })}>
              <option value="everything">Every clip, whole</option>
              <option value="highlights">Suggested highlights</option>
            </select>
          </label>

          <label className="opt">
            <span>Size</span>
            <select aria-label="Size" value={settings.resolution} onChange={(e) => update({ resolution: Number(e.target.value) as ReelSettings['resolution'] })}>
              <option value="720">720p</option>
              <option value="1080">1080p</option>
              <option value="2160">4K</option>
            </select>
          </label>
          <label className="opt">
            <span>Frame rate</span>
            <select aria-label="Frame rate" value={settings.fps} onChange={(e) => update({ fps: Number(e.target.value) as ReelSettings['fps'] })}>
              {[24, 25, 30, 60].map((fps) => (
                <option key={fps} value={fps}>{fps} fps</option>
              ))}
            </select>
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
        </>
      )}
    </section>
  )
}

/** Where in the song each cut ends ("0:12, 0:21.5"). Blank leaves it automatic: cuts snap to the beat. */
function CutTimes({ value, onCommit }: { value: number[]; onCommit: (value: number[]) => void }) {
  const [draft, setDraft] = useState(formatCutTimes(value))
  const [problem, setProblem] = useState<string | null>(null)
  return (
    <label className="opt">
      <span>Cut at song times</span>
      <input
        className="opt__text"
        aria-label="Cut at song times"
        placeholder="blank = automatic, or 0:12, 0:21.5"
        value={draft}
        aria-invalid={problem !== null}
        onChange={(event) => {
          setDraft(event.target.value)
          setProblem(null)
        }}
        onBlur={() => {
          try {
            const times = parseCutTimes(draft)
            if (times.join() !== value.join()) onCommit(times)
          } catch (error) {
            setProblem(error instanceof Error ? error.message : String(error))
          }
        }}
      />
      {problem && <span className="opt__problem" role="alert">{problem}</span>}
    </label>
  )
}
