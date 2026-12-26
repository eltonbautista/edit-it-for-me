import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'
import { focusView } from './focusView'

/** The file changed, or went, under what is on screen: the person says which to keep. */
function Question({ text, onChoose }: { text: string; onChoose(choice: 'reload' | 'keep'): void }) {
  return (
    <div className="banner" role="alert">
      <p>{text}</p>
      <div className="banner__actions">
        <button type="button" className="btn" onClick={(event) => { focusView(event.currentTarget); onChoose('reload') }}>Reload</button>
        <button type="button" className="btn" onClick={(event) => { focusView(event.currentTarget); onChoose('keep') }}>Keep mine</button>
      </div>
    </div>
  )
}

export function ConflictBanner() {
  const { state, dispatch } = useProject()
  const { conflict, layersConflict } = state
  const cutsFile = versionFiles(state.version).cuts
  return (
    <>
      {conflict && (
        <Question
          text={conflict.diskModified === null
            ? `${cutsFile} was deleted on disk${conflict.clean ? '' : ' while you have unsaved edits'}. Reload (an empty list) or keep yours and write it again?`
            : `${cutsFile} changed on disk while you have unsaved edits. Which version do you want?`}
          onChoose={(choice) => dispatch({ type: 'resolveConflict', choice })}
        />
      )}
      {layersConflict && (
        <Question
          text={layersConflict.modified === null
            ? 'layers.json was deleted on disk. Reload (no titles) or keep yours and write it again?'
            : 'layers.json changed on disk while you have unsaved titles. Which version do you want?'}
          onChoose={(choice) => dispatch({ type: 'resolveLayersConflict', choice })}
        />
      )}
    </>
  )
}
