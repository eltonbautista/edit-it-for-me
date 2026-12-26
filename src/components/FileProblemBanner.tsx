import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'
import { focusView } from './focusView'

/** reel.settings.json, summary.json, layers.json or a transcript exists but cannot be read. Said out loud instead of silently showing defaults. */
export function FileProblemBanner() {
  const { state, dispatch } = useProject()
  const { settingsError, summaryError, transcriptError, layersError } = state
  if (!settingsError && !summaryError && !transcriptError && !layersError) return null
  return (
    <div className="banner" role="alert">
      <div>
        {settingsError && <p>{`${settingsError.replace('reel.settings.json', versionFiles(state.version).settings)}. The options show defaults and changes are not saved, so the file is not overwritten.`}</p>}
        {summaryError && <p>{`${summaryError}. Summary notes are hidden until summarize.py writes a valid one.`}</p>}
        {layersError && <p>{`${layersError}. Titles can't be changed until it is fixed, so the file is not overwritten.`}</p>}
        {transcriptError && <p>{`Can't read ${transcriptError}. The other transcripts are not affected.`}</p>}
      </div>
      {settingsError && (
        <div className="banner__actions">
          <button type="button" className="btn" onClick={(event) => { focusView(event.currentTarget); dispatch({ type: 'clearSettingsError' }) }}>Use defaults and overwrite</button>
        </div>
      )}
    </div>
  )
}
