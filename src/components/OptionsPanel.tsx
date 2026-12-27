import { drawings } from '../core/cards'
import { nameOf } from '../core/clipName'
import { formatCutTimes, parseCutTimes } from '../core/cutTimes'
import { isPicture, TITLE_CHARS } from '../core/layers'
import { hasLook, withLook } from '../core/look'
import type { Look } from '../core/look'
import { messageOf } from '../core/messageOf'
import type { ReelSettings } from '../core/types'
import { useProject } from '../state/useProject'
import { LANGUAGE_CODE } from '../store/parse'
import { DraftBox } from './DraftBox'

/** A number box. Text that is not a number goes back to the saved value; one out of bounds is brought inside them. */
function NumberBox({ label, value, step, min = -Infinity, max = Infinity, onCommit }: {
  label: string
  value: number
  step?: number
  min?: number
  max?: number
  onCommit: (value: number) => void
}) {
  return (
    <label className="opt">
      <span>{label}</span>
      <DraftBox
        className="opt__num"
        aria-label={label}
        inputMode="decimal"
        step={step}
        value={String(value)}
        onCommit={(text) => {
          const parsed = Math.min(max, Math.max(min, Number(text)))
          if (text.trim() !== '' && Number.isFinite(parsed) && parsed !== value) onCommit(parsed)
        }}
      />
    </label>
  )
}

/** A text box. Empty means "none" (null). */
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
  return (
    <label className="opt">
      <span>{label}</span>
      <DraftBox
        className="opt__text"
        aria-label={name}
        placeholder={placeholder}
        value={value ?? ''}
        problem={check?.(value ?? '')}
        onCommit={(text) => {
          const wrong = check?.(text) ?? null
          const next = text.trim() === '' ? null : text.trim()
          if (wrong === null && next !== value) onCommit(next)
          return wrong
        }}
      />
    </label>
  )
}

/** Whisper knows languages by code, not by name. */
const languageProblem = (text: string) =>
  LANGUAGE_CODE.test(text) ? null : 'Write a short code such as en or fr, or leave it empty.'

/** The render refuses a longer one. */
const titleProblem = (text: string) => ([...text.trim()].length > TITLE_CHARS ? `At most ${TITLE_CHARS} characters.` : null)

const LOOKS: [Look, string][] = [['above', 'Graphics above your head'], ['behind', 'Graphics behind you']]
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
  const drawn = drawings(state.layers)
  const pictures = state.media.filter((name) => isPicture(name) && !drawn.has(name))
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
              <NumberBox label="Silence threshold (dB)" value={settings.silenceDb} max={0} onCommit={(silenceDb) => update({ silenceDb })} />
              <NumberBox label="Shortest pause (s)" value={settings.minSilence} step={0.1} min={0} onCommit={(minSilence) => update({ minSilence })} />
            </>
          )}
        </>
      )}
      {part === 'look' && (
        <>
          <div className="opt opt--wide" role="group" aria-label="Creator look" aria-describedby="creator-hint">
            <span>Creator look</span>
            {LOOKS.map(([look, name]) => (
              <button key={look} type="button" className="btn" aria-pressed={hasLook(settings, look)}
                onClick={() => dispatch({ type: 'setSettings', settings: withLook(settings, look) })}>
                {name}
              </button>
            ))}
          </div>
          <p className="opt__hint" id="creator-hint">
            One press sets it all for a talking video: short captions, an opening title, small zooms, pauses out, and
            graphics that come up on what you say.
          </p>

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
                <span>Caption length</span>
                <select aria-label="Caption length" value={settings.captionLength} onChange={(e) => update({ captionLength: e.target.value as ReelSettings['captionLength'] })}>
                  <option value="full">A line or two</option>
                  <option value="short">A few words</option>
                </select>
              </label>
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
            <span>Opening title</span>
            <input type="checkbox" aria-describedby={settings.hook !== null ? 'hook-hint' : undefined} checked={settings.hook !== null}
              onChange={(e) => update({ hook: e.target.checked ? '' : null })} />
          </label>
          {settings.hook !== null && (
            <>
              <TextBox label="Its words" name="Words of the opening title" placeholder="the first thing said" value={settings.hook || null}
                check={titleProblem} onCommit={(hook) => update({ hook: hook ?? '' })} />
              <p className="opt__hint" id="hook-hint">
                On for the first 4 seconds. The preview has it at the top; the finished video has it under your chin when it
                would be over your face there.
              </p>
            </>
          )}

          <label className="opt">
            <span>Pictures and graphics</span>
            <select aria-label="Pictures and graphics" aria-describedby="popups-hint" value={settings.popups}
              onChange={(e) => update({ popups: e.target.value as ReelSettings['popups'] })}>
              <option value="off">None by themselves</option>
              <option value="above">Above your head</option>
              <option value="behind">Behind you</option>
            </select>
          </label>
          <p className="opt__hint" id="popups-hint">
            They are placed on what is said when the video is rendered: numbers, lists, emoji, and your own pictures. One
            named coffee.jpg, in the folder or in a folder in it called pictures, comes up when you say coffee. Each has a
            mark in the script, to change it or take it out.
            {settings.popups === 'behind' && ' You are cut out of the footage to stand in front of them, so the first render takes longer.'}
          </p>

          <label className="opt">
            <span>Zoom between sentences</span>
            <input type="checkbox" aria-describedby="zoom-hint" checked={settings.zoomCuts} onChange={(e) => update({ zoomCuts: e.target.checked })} />
          </label>
          <p className="opt__hint" id="zoom-hint">Every other sentence is a little closer. You see it after rendering, not in the preview.</p>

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
          <TextBox label="Language" placeholder="automatic, or en, fr, ..." value={settings.language} check={languageProblem} onCommit={(language) => update({ language: language?.toLowerCase() ?? null })} />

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

          <TextBox label="Music" name="Music file" placeholder="song.mp3 (in the folder)" value={settings.music} onCommit={(music) => update({ music })} />
          {settings.music && (
            <>
              <NumberBox label="Music volume" value={settings.musicVolume} step={0.05} min={0} onCommit={(musicVolume) => update({ musicVolume })} />
              <label className="opt">
                <span>Lower music under speech</span>
                <input type="checkbox" checked={settings.duck} onChange={(e) => update({ duck: e.target.checked })} />
              </label>
              <label className="opt">
                <span>Cut on the beat</span>
                <input type="checkbox" checked={settings.beatSync} onChange={(e) => update({ beatSync: e.target.checked })} />
              </label>
              <CutTimes value={settings.cutTimes} onCommit={(cutTimes) => update({ cutTimes })} />
              <NumberBox label="Music starts at (s)" value={settings.musicStart} step={1} min={0} onCommit={(musicStart) => update({ musicStart })} />
            </>
          )}

          <TextBox label="Narration voice" placeholder="system voice" value={settings.voice} onCommit={(voice) => update({ voice })} />
          <TextBox label="Voiceover file" placeholder="me.m4a (in the folder)" value={settings.voiceover} onCommit={(voiceover) => update({ voiceover })} />
          {settings.voiceover && (
            <NumberBox label="Voiceover starts at (s)" value={settings.voiceoverStart} step={0.5} min={0} onCommit={(voiceoverStart) => update({ voiceoverStart })} />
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
  return (
    <label className="opt">
      <span>Cut at song times</span>
      <DraftBox
        className="opt__text"
        aria-label="Cut at song times"
        placeholder="blank = automatic, or 0:12, 0:21.5"
        value={formatCutTimes(value)}
        onCommit={(text) => {
          try {
            const times = parseCutTimes(text)
            if (times.join() !== value.join()) onCommit(times)
            return null
          } catch (error) {
            return messageOf(error)
          }
        }}
      />
    </label>
  )
}
