import { useProject } from '../state/useProject'

/** Shown when a write failed. The edits are still on screen; saving is tried again on Retry or the next edit. */
export function SaveErrorBanner() {
  const { state, dispatch } = useProject()
  const error = state.saveError
  if (!error) return null
  return (
    <div className="banner" role="alert">
      <p>
        {error.what === 'cuts' && `Couldn't save cuts.txt: ${error.message}. Your edits are still here, but not on disk yet.`}
        {error.what === 'settings' && `Couldn't save the options: ${error.message}. Change one again to retry.`}
        {error.what === 'transcript' && `Couldn't save the transcript correction: ${error.message}. Make it again to retry.`}
      </p>
      {error.what === 'cuts' && (
        <div className="banner__actions">
          <button type="button" className="btn" onClick={() => dispatch({ type: 'retrySave' })}>Retry</button>
        </div>
      )}
    </div>
  )
}
