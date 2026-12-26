import { useRef, useState } from 'react'
import { MIN_CUT_SECONDS } from '../core/types'
import { newId } from '../core/id'
import { lookup } from '../core/lookup'
import { formatTime } from '../core/time'
import { readLength } from '../hooks/readLength'
import { useClipUrl } from '../hooks/useClipUrl'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useProject } from '../state/useProject'
import { EditPreview } from './EditPreview'

export type PreviewView = 'edit' | 'render' | 'source'

/** A source clip. Set In / Set Out / Add cut turn the playhead position into a new cut. */
function SourceClip({ clip }: { clip: string }) {
  const { state, dispatch } = useProject()
  const video = useRef<HTMLVideoElement>(null) // like a template ref="video" in Vue: .current is the DOM element
  const [inPoint, setInPoint] = useState<number | null>(null)
  const [outPoint, setOutPoint] = useState<number | null>(null)
  const src = useClipUrl(clip)

  const playhead = () => video.current?.currentTime ?? 0
  const invalid = outPoint !== null && outPoint - (inPoint ?? 0) <= MIN_CUT_SECONDS

  const addCut = () => {
    if (invalid) return
    dispatch({ type: 'edit', edit: { op: 'add', cut: { id: newId(), file: clip, start: inPoint ?? 0, end: outPoint } } })
    setInPoint(null)
    setOutPoint(null)
  }

  return (
    <>
      <div className="prev__phone">
        {src && (
          <video
            ref={video}
            src={src}
            controls
            playsInline
            onLoadedMetadata={(event) =>
              // also when the length is known: until the video has it too, its own controls can't be used to seek
              readLength(event.currentTarget, (length) => {
                if (lookup(state.durations, clip) === undefined) dispatch({ type: 'durationFound', file: clip, duration: length })
              })}
            onError={() => dispatch({ type: 'previewFailed', file: clip })}
          />
        )}
      </div>
      <div className="prev__cut">
        <button type="button" className="btn" onClick={() => setInPoint(playhead())}>Set In</button>
        <button type="button" className="btn" onClick={() => setOutPoint(playhead())}>Set Out</button>
        <button type="button" className="btn btn--primary" disabled={state.readOnly || invalid} onClick={addCut}>Add cut</button>
        <span className="prev__points">
          {inPoint === null ? 'start' : formatTime(inPoint)} → {outPoint === null ? 'end' : formatTime(outPoint)}
        </span>
      </div>
    </>
  )
}

interface PhonePreviewProps {
  /** The clip chosen in the media panel. */
  clip: string | null
  view: PreviewView
  onView(view: PreviewView): void
  player: CutPlayerApi
}

/** The edit played live, the last render, or one source clip. */
export function PhonePreview({ clip, view, onView, player }: PhonePreviewProps) {
  const { renderUrl } = useProject().state
  const tabs = [
    { id: 'edit', name: 'Edit', ready: true },
    { id: 'render', name: 'Render', ready: renderUrl !== null },
    { id: 'source', name: 'Source clip', ready: clip !== null },
  ] as const
  const showing = tabs.find((tab) => tab.id === view)?.ready ? view : 'edit'

  return (
    <section className="prev">
      <div className="prev__tabs">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" className={`btn${showing === tab.id ? ' btn--primary' : ''}`} aria-pressed={showing === tab.id}
            disabled={!tab.ready} onClick={() => onView(tab.id)}>
            {tab.name}
          </button>
        ))}
      </div>
      {showing === 'edit' && <EditPreview player={player} />}
      {showing === 'render' && renderUrl && (
        <div className="prev__phone"><video src={renderUrl} controls playsInline /></div>
      )}
      {/* key: another clip starts with fresh In and Out points */}
      {showing === 'source' && clip && <SourceClip key={clip} clip={clip} />}
    </section>
  )
}
