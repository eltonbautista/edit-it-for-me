import { useProject } from '../state/useProject'

export function ConflictBanner() {
  const { state, dispatch } = useProject()
  if (!state.conflict) return null
  return (
    <div className="banner" role="alert">
      <p>cuts.txt changed on disk while you have unsaved edits. Which version do you want?</p>
      <div className="banner__actions">
        <button type="button" className="btn" onClick={() => dispatch({ type: 'resolveConflict', choice: 'reload' })}>Reload</button>
        <button type="button" className="btn" onClick={() => dispatch({ type: 'resolveConflict', choice: 'keep' })}>Keep mine</button>
      </div>
    </div>
  )
}
