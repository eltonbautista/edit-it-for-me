import { useProject } from '../state/useProject'

export function ConflictBanner() {
  const { state, dispatch } = useProject()
  if (!state.conflict) return null
  return (
    <div className="banner" role="alert">
      <p>
        {state.conflict.diskModified === null
          ? `cuts.txt was deleted on disk${state.conflict.clean ? '' : ' while you have unsaved edits'}. Reload (an empty list) or keep yours and write it again?`
          : 'cuts.txt changed on disk while you have unsaved edits. Which version do you want?'}
      </p>
      <div className="banner__actions">
        <button type="button" className="btn" onClick={() => dispatch({ type: 'resolveConflict', choice: 'reload' })}>Reload</button>
        <button type="button" className="btn" onClick={() => dispatch({ type: 'resolveConflict', choice: 'keep' })}>Keep mine</button>
      </div>
    </div>
  )
}
