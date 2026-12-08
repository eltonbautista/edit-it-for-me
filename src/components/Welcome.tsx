import { useEffect, useState } from 'react'
import { listRecents } from '../store/recents'
import type { Recent } from '../store/recents'
import { useProject } from '../state/useProject'

export function Welcome() {
  const { openFolder, reopenRecent } = useProject()
  const [recents, setRecents] = useState<Recent[]>([])
  const canOpen = typeof window.showDirectoryPicker === 'function'

  useEffect(() => {
    let cancelled = false
    listRecents().then((list) => !cancelled && setRecents(list)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div className="welcome">
      <h1>Edit It For Me</h1>
      <p>Open the folder that holds your clips. This app shows and edits the cuts Claude wrote, and plays the latest render. It never renders and never uploads anything.</p>
      {canOpen ? (
        <button type="button" className="btn btn--primary" onClick={() => void openFolder()}>Open folder</button>
      ) : (
        <p>This browser can't open folders. Use a Chromium-based browser (Chrome, Edge, Brave or Arc).</p>
      )}
      {canOpen && recents.length > 0 && (
        <div className="welcome__recents">
          <p>Recent</p>
          {recents.map((recent, i) => (
            <button key={`${i}-${recent.name}`} type="button" className="btn" onClick={() => void reopenRecent(recent.name)}>{recent.name}</button>
          ))}
        </div>
      )}
    </div>
  )
}
