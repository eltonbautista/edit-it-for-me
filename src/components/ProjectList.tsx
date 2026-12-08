import { useEffect, useState } from 'react'
import { listRecents } from '../store/recents'
import type { Recent } from '../store/recents'
import { useProject } from '../state/useProject'

export function ProjectList() {
  const { state, openFolder, reopenRecent } = useProject()
  const [recents, setRecents] = useState<Recent[]>([])

  // Refresh when a different folder opens: it has just been added to the recents.
  useEffect(() => {
    let cancelled = false
    listRecents().then((list) => !cancelled && setRecents(list)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [state.storeName])

  return (
    <aside className="plist">
      <p className="plist__brand">Edit It For Me</p>
      <h2 className="plist__head">
        Projects
        <button type="button" className="plist__new" aria-label="Open folder" onClick={() => void openFolder()}>+</button>
      </h2>
      {state.openError && <p className="plist__error" role="alert">{state.openError}</p>}
      {recents.length === 0 && <p className="plist__empty">Folders you open will show up here.</p>}
      {recents.map((recent, i) => (
        <button
          key={`${i}-${recent.name}`}
          type="button"
          className={`pcard${recent.name === state.storeName ? ' pcard--on' : ''}`}
          onClick={() => void reopenRecent(recent)}
        >{recent.name}</button>
      ))}
    </aside>
  )
}
