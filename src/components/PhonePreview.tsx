import { useRef, useState } from 'react'
import { MIN_CUT_SECONDS } from '../core/types'
import { newId } from '../core/id'
import { formatTime } from '../core/time'
import { useClipUrl } from '../hooks/useClipUrl'
import { useProject } from '../state/useProject'

/**
 * Plays reel.mp4 when there is one, otherwise the clip chosen in the media panel.
 * While a source clip plays, Set In / Set Out / Add cut turn the playhead position into a new cut.
 */
export function PhonePreview({ clip }: { clip: string | null }) {
  const { state, dispatch } = useProject()
  const video = useRef<HTMLVideoElement>(null) // like a template ref="video" in Vue: .current is the DOM element
  const hasRender = state.renderUrl !== null
  // Choosing a clip starts on the source clip. The parent gives this component key={clip}, so it re-mounts per clip.
  const [view, setView] = useState<'reel' | 'source'>(clip ? 'source' : 'reel')
  const [inPoint, setInPoint] = useState<number | null>(null)
  const [outPoint, setOutPoint] = useState<number | null>(null)

  const showing = view === 'reel' && hasRender ? 'reel' : clip ? 'source' : hasRender ? 'reel' : null
  const sourceUrl = useClipUrl(showing === 'source' ? clip : null)
  const src = showing === 'reel' ? state.renderUrl : sourceUrl

  const playhead = () => video.current?.currentTime ?? 0
  const invalid = outPoint !== null && outPoint - (inPoint ?? 0) <= MIN_CUT_SECONDS

  const addCut = () => {
    if (!clip || invalid) return
    dispatch({ type: 'edit', edit: { op: 'add', cut: { id: newId(), file: clip, start: inPoint ?? 0, end: outPoint } } })
    setInPoint(null)
    setOutPoint(null)
  }

  return (
    <section className="prev">
      {showing === null ? (
        <p className="prev__empty">Pick a clip or run reel_maker.py to see a result</p>
      ) : (
        <>
          {hasRender && clip && (
            <div className="prev__tabs">
              <button type="button" className={`btn${showing === 'reel' ? ' btn--primary' : ''}`} onClick={() => setView('reel')}>Reel</button>
              <button type="button" className={`btn${showing === 'source' ? ' btn--primary' : ''}`} onClick={() => setView('source')}>Source clip</button>
            </div>
          )}
          <div className="prev__phone">
            {src && (
              <video
                ref={video}
                src={src}
                controls
                playsInline
                onLoadedMetadata={(event) => {
                  const length = event.currentTarget.duration
                  if (showing === 'source' && clip && state.durations[clip] === undefined && Number.isFinite(length)) {
                    dispatch({ type: 'durationFound', file: clip, duration: length })
                  }
                }}
                onError={() => showing === 'source' && clip && dispatch({ type: 'previewFailed', file: clip })}
              />
            )}
          </div>
          {showing === 'source' && clip && (
            <div className="prev__cut">
              <button type="button" className="btn" onClick={() => setInPoint(playhead())}>Set In</button>
              <button type="button" className="btn" onClick={() => setOutPoint(playhead())}>Set Out</button>
              <button type="button" className="btn btn--primary" disabled={state.readOnly || invalid} onClick={addCut}>Add cut</button>
              <span className="prev__points">
                {inPoint === null ? 'start' : formatTime(inPoint)} → {outPoint === null ? 'end' : formatTime(outPoint)}
              </span>
            </div>
          )}
        </>
      )}
    </section>
  )
}
