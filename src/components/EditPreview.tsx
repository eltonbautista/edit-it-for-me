import { useCallback, useEffect, useState } from 'react'
import { isCard } from '../core/cards'
import { durationOf, nameOf } from '../core/clipName'
import { isWide } from '../core/layers'
import { editTime } from '../core/playback'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { usePlacedLayers } from '../hooks/usePlacedLayers'
import { useProject } from '../state/useProject'
import { BrollOverlay } from './BrollOverlay'
import { CaptionOverlay } from './CaptionOverlay'
import { TitleOverlay } from './TitleOverlay'
import { mmss } from './mmss'

/** Space plays or pauses, except where it types, ticks or presses something. */
function useSpaceBar(toggle: () => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== ' ' || event.metaKey || event.ctrlKey || event.altKey) return
      if ((event.target as Element).closest?.('button, summary, textarea, select, input:not([type="range"]), [contenteditable]')) return
      event.preventDefault() // no scrolling
      if (!event.repeat) toggle()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggle])
}

/** Play or pause, and where in the edit we are. Its own component, so only this redraws as the time moves. */
function Transport({ player }: { player: CutPlayerApi }) {
  const { doc, durations } = useProject().state
  const { playing, toggle, seek, onTick } = player
  useSpaceBar(toggle) // here, so that Space is only taken while there is something to play
  const [at, setAt] = useState(0)
  useEffect(() => onTick((time) => setAt(Math.round(time * 10) / 10)), [onTick])
  // until every clip's length is known there is no total to scrub along
  const measured = doc.cuts.every((cut) => cut.end !== null || durationOf(durations, cut.file) !== undefined)
  const total = measured ? editTime(doc.cuts, durations, doc.cuts.length, 0) : 0

  return (
    <div className="prev__transport">
      <button type="button" className="btn" onClick={toggle} title="Space">{playing ? 'Pause' : 'Play'}</button>
      <input type="range" aria-label="Position in the edit" min={0} max={total} step={0.1} value={Math.min(at, total)}
        disabled={!measured} onChange={(event) => seek(Number(event.target.value))} />
      <span className="prev__points">{measured ? `${mmss(at)} / ${mmss(total)}` : '…'}</span>
    </div>
  )
}

/** The edit as it will play, straight from the source clips: nothing is rendered. */
export function EditPreview({ player }: { player: CutPlayerApi }) {
  const { doc, settings, media } = useProject().state
  const on = usePlacedLayers()
  // B-roll that would not load; looked at again when the files in the folder change
  const [broken, setBroken] = useState<string[]>([])
  const [seen, setSeen] = useState(media)
  if (seen !== media) {
    setSeen(media)
    setBroken([])
  }
  const onBroken = useCallback((name: string) => setBroken((names) => (names.includes(name) ? names : [...names, name])), [])

  if (doc.cuts.length === 0) {
    return <p className="prev__empty">Nothing to play yet. Add a cut, or start the render command below: it writes a first cut from your clips.</p>
  }
  const [across, down] = settings.aspect.split(':').map(Number)
  const skipped = player.skipped.filter((file) => doc.cuts.some((cut) => cut.file === file))
  const isBroken = (name: string) => !media.includes(name) || broken.includes(name)
  const notShown = broken.filter((name) => on.media.some(({ layer }) => !isCard(layer) && nameOf(layer.media) === name))
  const sketched = on.media.some(({ layer }) => isCard(layer) && isBroken(nameOf(layer.media)))
  const wide = isWide({ width: across, height: down })
  return (
    <>
      <div className={`prev__frame prev__frame--${settings.fit}${wide ? ' prev__frame--wide' : ''}`} style={{ aspectRatio: `${across} / ${down}`, width: `min(100%, ${Math.round((360 * across) / down)}px)` }}
        onClick={player.toggle}>
        <video ref={player.videoRef} className="prev__clip" playsInline preload="auto" />
        <BrollOverlay on={on} onTick={player.onTick} playing={player.playing} broken={broken} onBroken={onBroken} />
        <TitleOverlay on={on} onTick={player.onTick} />
        {settings.captions && <CaptionOverlay onTick={player.onTick} />}
      </div>
      <Transport player={player} />
      {(settings.removeSilence || settings.maxLength !== null) && (
        <p className="prev__note">
          {settings.removeSilence
            ? 'Remove pauses is on, so the render will be shorter than this preview.'
            : `The render stops at the ${settings.maxLength} s length cap, so it will be shorter than a longer preview.`}
        </p>
      )}
      {on.media.some(({ layer }) => layer.placement === 'behind') && (
        <p className="prev__note">Behind you: the render has you cut out of the footage, in front of the picture. Here the footage is in a box.</p>
      )}
      {sketched && <p className="prev__note">A graphic you added or changed is only a sketch here until the next render draws it.</p>}
      {notShown.length > 0 && (
        <p className="shot__warn" role="status">B-roll left out of the preview, as it can't be shown here: {notShown.join(', ')}</p>
      )}
      {skipped.length > 0 && (
        <p className="shot__warn" role="status">Skipped, as it can't be played here: {skipped.join(', ')}</p>
      )}
    </>
  )
}
