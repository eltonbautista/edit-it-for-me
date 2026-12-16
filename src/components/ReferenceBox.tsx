import { useEffect, useState } from 'react'
import { beatWords, lookWords, paceWord, planWords, soundWords, trendWords } from '../core/styleWords'
import type { StyleBreakdown, StyleProfile } from '../core/types'
import { useProject } from '../state/useProject'

/** How often the box looks for a new style.json while a reference is set. */
export const REFERENCE_POLL_MS = 2000

interface Seen {
  profile: StyleProfile
  sheetUrl: string | null
  modified: number
}

/**
 * "Make mine like this one": a link or a file name in, a breakdown out. The app cannot download or measure anything
 * (it never runs programs), so it saves the reference in reel.settings.json; the `reel.py --watch` command in
 * "Make the reel" picks that up, measures it with style.py and writes style.json, which this box shows.
 */
export function ReferenceBox() {
  const { state, dispatch, store } = useProject()
  const { settings } = state
  const reference = settings.reference
  const [draft, setDraft] = useState(reference ?? '')
  const [seen, setSeen] = useState<Seen | null>(null)
  const [unreadable, setUnreadable] = useState(false)

  const setSettings = (patch: Partial<typeof settings>) => dispatch({ type: 'setSettings', settings: { ...settings, ...patch } })

  // Look for style.json now and every few seconds while a reference is set. Like a Vue `watch` with a timer:
  // the cleanup runs when the reference changes or the box goes away, so no timer or picture URL is left behind.
  useEffect(() => {
    if (!store || !reference) return
    let alive = true
    let modified: number | null = null
    let sheet: string | null = null

    const look = async () => {
      try {
        const got = await store.readStyle()
        if (!alive) {
          if (got?.sheetUrl) URL.revokeObjectURL(got.sheetUrl)
          return
        }
        setUnreadable(false)
        if (!got) return
        if (got.modified === modified) {
          if (got.sheetUrl) URL.revokeObjectURL(got.sheetUrl) // nothing new: drop the copy the read made
          return
        }
        modified = got.modified
        if (sheet) URL.revokeObjectURL(sheet)
        sheet = got.sheetUrl
        setSeen({ profile: got.profile, sheetUrl: got.sheetUrl, modified: got.modified })
      } catch {
        if (alive) setUnreadable(true)
      }
    }
    void look()
    const timer = setInterval(() => void look(), REFERENCE_POLL_MS)
    return () => {
      alive = false
      clearInterval(timer)
      if (sheet) URL.revokeObjectURL(sheet)
      setSeen(null)
    }
  }, [store, reference])

  const commit = () => {
    const next = draft.trim() === '' ? null : draft.trim()
    if (next !== reference) setSettings({ reference: next })
  }

  // style.json from an earlier reference is not this one's: wait for the render command to replace it.
  const current = seen && reference && seen.profile.source === reference ? seen : null

  return (
    <section className="ref">
      <div className="aside__head">Reference</div>
      {!reference && (
        <p className="ref__hint">
          Have an edit you want yours to feel like? Paste a YouTube, Instagram or TikTok link, or save the video in this folder and type its file name.
          It is measured on your computer (pace, beat, sound, look) and your cuts are shaped to match.
        </p>
      )}
      <label className="opt">
        <span>Link or file name</span>
        <input
          className="opt__text ref__input"
          aria-label="Reference link or file name"
          placeholder="https://… or reference.mp4"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        />
      </label>

      {reference && (
        <>
          <label className="opt">
            <span>Match its pacing</span>
            <input type="checkbox" checked={settings.matchPacing} onChange={(event) => setSettings({ matchPacing: event.target.checked })} />
          </label>
          {unreadable && <p className="ref__problem" role="alert">Couldn't read style.json. Run the render again to rebuild it.</p>}
          {!unreadable && !current && (
            <p className="ref__wait" role="status">
              Waiting for the render command to measure it. Keep the "Keep rendering while I edit" command running, or run it once.
            </p>
          )}
          {current && 'error' in current.profile && (
            <p className="ref__problem" role="alert">{current.profile.error}</p>
          )}
          {current && !('error' in current.profile) && (
            <Breakdown profile={current.profile} sheetUrl={current.sheetUrl} matchPacing={settings.matchPacing} hasMusic={settings.music !== null} />
          )}
          <button type="button" className="ref__remove" onClick={() => { setDraft(''); setSettings({ reference: null }) }}>
            Remove reference
          </button>
        </>
      )}
    </section>
  )
}

function Breakdown({ profile, sheetUrl, matchPacing, hasMusic }: { profile: StyleBreakdown; sheetUrl: string | null; matchPacing: boolean; hasMusic: boolean }) {
  const longest = Math.max(...profile.shots, 0.1)
  return (
    <div className="ref__result">
      <div className="ref__title">{profile.title ?? profile.source}</div>
      <dl className="ref__facts">
        <dt>Pace</dt>
        <dd>{paceWord(profile.pace.median)}: {profile.pace.count === 1 ? '1 shot' : `${profile.pace.count} shots`}, usually {profile.pace.median.toFixed(1)} s, {trendWords(profile.pace.trend)}</dd>
        <dt>Music</dt>
        <dd>{beatWords(profile.tempo)}</dd>
        <dt>Sound</dt>
        <dd>{soundWords(profile.sound)}</dd>
        <dt>Look</dt>
        <dd>{lookWords(profile.look)}</dd>
      </dl>
      <div className="ref__bars" role="img" aria-label={`Shot lengths, in order: ${profile.shots.map((s) => s.toFixed(1)).join(', ')} seconds`}>
        {profile.shots.map((length, i) => (
          <span key={i} className="ref__bar" style={{ height: `${Math.max(8, (length / longest) * 100)}%` }} title={`${length.toFixed(1)} s`} />
        ))}
      </div>
      {sheetUrl && <img className="ref__sheet" src={sheetUrl} alt="Twelve frames from the reference, in order" />}
      <p className="ref__plan">{planWords(profile, matchPacing, hasMusic)}</p>
    </div>
  )
}
