import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'

/** Shown when a write failed. The edits are still on screen; the notice says, or has a button for, how to try again. */
export function SaveErrorBanner() {
  const { state, dispatch } = useProject()
  const { saveError: error, layersSaveError } = state
  if (!error && !layersSaveError) return null
  const files = versionFiles(state.version)
  const retry = () => dispatch({ type: 'retrySave' })
  return (
    <div className="banner" role="alert">
      <div>
        {layersSaveError && <p>{`Couldn't save layers.json: ${layersSaveError}. Your titles are still here, but not on disk yet.`}</p>}
        {error && (
          <p>
            {error.what === 'cuts' && `Couldn't save ${files.cuts}: ${error.message}. Your edits are still here, but not on disk yet.`}
            {error.what === 'settings' && `Couldn't save the options: ${error.message.replace('reel.settings.json', files.settings)}. Change one again to retry.`}
            {error.what === 'transcript' && `Couldn't save the transcript correction: ${error.message}.`}
          </p>
        )}
      </div>
      {(layersSaveError || error?.what === 'cuts' || error?.retry) && (
        <div className="banner__actions">
          <button type="button" className="btn" onClick={retry}>Retry</button>
        </div>
      )}
    </div>
  )
}
