import { lookup } from '../core/lookup'
import { readLength } from '../hooks/readLength'
import { useClipUrl } from '../hooks/useClipUrl'
import { useProject } from '../state/useProject'
import { mmss } from './mmss'

/** One clip: its first frame (a paused, muted <video>) and its length. The video also tells us the length and whether it plays. */
function ClipTile({ file, selected, onSelect }: { file: string; selected: boolean; onSelect: (file: string) => void }) {
  const { state, dispatch } = useProject()
  const url = useClipUrl(file)
  const duration = lookup(state.durations, file)
  const failed = state.unplayable.includes(file)

  return (
    <button type="button" className={`tile${selected ? ' tile--sel' : ''}`} aria-label={file} onClick={() => onSelect(file)}>
      {url && (
        <video
          src={url}
          preload="metadata"
          muted
          onLoadedMetadata={(event) => {
            if (duration === undefined) readLength(event.currentTarget, (length) => dispatch({ type: 'durationFound', file, duration: length }))
          }}
          onError={() => dispatch({ type: 'previewFailed', file })}
        />
      )}
      <small>{failed ? 'no preview' : duration === undefined ? '' : mmss(duration)}</small>
    </button>
  )
}

export function MediaPanel({ selected, onSelect }: { selected: string | null; onSelect: (file: string) => void }) {
  const { state } = useProject()
  return (
    <section className="media">
      <div className="aside__head">Clips</div>
      {state.clips.length === 0 ? (
        <p className="media__empty">No video clips in this folder</p>
      ) : (
        <div className="media__grid">
          {state.clips.map((file) => (
            <ClipTile key={file} file={file} selected={file === selected} onSelect={onSelect} />
          ))}
        </div>
      )}
    </section>
  )
}
