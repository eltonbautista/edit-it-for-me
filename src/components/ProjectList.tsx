import { useRecents } from '../hooks/useRecents'
import { useProject } from '../state/useProject'
import { RecentFolder } from './RecentFolder'

export function ProjectList() {
  const { state, openFolder, reopenRecent } = useProject()
  // Refresh when a different folder opens: it has just been added to the recents.
  const { recents, removed, remove } = useRecents(state.storeName)

  return (
    <aside className="plist">
      <p className="plist__brand">Edit It For Me</p>
      <h2 className="plist__head">
        Projects
        <button type="button" className="plist__new" aria-label="Open folder" onClick={() => void openFolder()}>+</button>
      </h2>
      {state.openError && <p className="plist__error" role="alert">{state.openError}</p>}
      {recents.length === 0 && <p className="plist__empty">Folders you open will show up here.</p>}
      {recents.map((recent) => (
        <RecentFolder
          key={recent.id}
          recent={recent}
          className={`pcard${recent.name === state.storeName ? ' pcard--on' : ''}`}
          onOpen={(one) => void reopenRecent(one)}
          onRemove={(one) => void remove(one)}
        />
      ))}
      {removed !== '' && <p className="plist__empty" role="status">{removed}</p>}
    </aside>
  )
}
