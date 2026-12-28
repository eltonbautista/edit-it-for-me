import { useRecents } from '../hooks/useRecents'
import { useProject } from '../state/useProject'
import { RecentFolder } from './RecentFolder'

export function Welcome() {
  const { openFolder, reopenRecent } = useProject()
  const canOpen = typeof window.showDirectoryPicker === 'function'
  const { recents, removed, remove } = useRecents()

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
          {recents.map((recent) => (
            <RecentFolder key={recent.id} recent={recent} className="btn" onOpen={(one) => void reopenRecent(one)} onRemove={(one) => void remove(one)} />
          ))}
        </div>
      )}
      {removed !== '' && <p role="status">{removed}</p>}
    </div>
  )
}
