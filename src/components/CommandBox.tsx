import { useEffect, useState } from 'react'
import { buildCommand } from '../core/command'
import { DEFAULT_SCRIPT_PATH } from '../core/scriptPath'
import { useStoredText } from '../hooks/useStoredText'
import { useProject } from '../state/useProject'

/** The last part of a path: "~/Downloads/trip/" gives "trip". */
const folderName = (path: string) => path.replace(/\/+$/, '').split('/').pop() ?? ''

/** The reel_maker.py command for the current settings, ready to paste into the terminal. */
export function CommandBox() {
  const { state } = useProject()
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  // A browser only knows a folder's name, so by default the shell looks it up. A typed path overrides that
  // (for several folders with the same name). The script's location is filled in when the app starts.
  const [folderPath, setFolderPath] = useStoredText(`edit-it-for-me:folder:${state.storeName}`)
  const [scriptPath, setScriptPath] = useStoredText('edit-it-for-me:script')
  const folder = folderPath.trim()
  const script = scriptPath.trim() || DEFAULT_SCRIPT_PATH || undefined
  const command = buildCommand(state.settings, { folder: folder || state.storeName, findByName: folder === '', script })

  // Go back to "Copy" after a moment. Returning clearTimeout from the effect is Vue's onUnmounted for a timer.
  useEffect(() => {
    if (status !== 'copied') return
    const timer = setTimeout(() => setStatus('idle'), 1500)
    return () => clearTimeout(timer)
  }, [status])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return (
    <section className="cmd">
      <div className="aside__head">Render command</div>
      <label className="cmd__field">
        <span>Folder path (optional)</span>
        <input
          aria-label="Folder path (optional)"
          placeholder={`~/Downloads/${state.storeName}`}
          value={folderPath}
          onChange={(event) => setFolderPath(event.target.value)}
        />
      </label>
      <label className="cmd__field">
        <span>Script path</span>
        <input
          aria-label="Script path"
          placeholder={DEFAULT_SCRIPT_PATH || 'assets/script/reel_maker.py'}
          value={scriptPath}
          onChange={(event) => setScriptPath(event.target.value)}
        />
      </label>
      {folder === '' && (
        <p className="cmd__hint">
          The command looks for a folder named {state.storeName} under your home folder. If you have several with that name, paste the one you want above.
        </p>
      )}
      {folder !== '' && folderName(folder) !== state.storeName && (
        <p className="cmd__hint">{`That path ends in "${folderName(folder)}", but the open folder is "${state.storeName}". Is it the right folder?`}</p>
      )}
      {folder.startsWith('~/') && /\s/.test(folder) && (
        <p className="cmd__hint">A path with spaces is quoted, so the shell won't expand ~. Write the full path instead (/Users/you/...).</p>
      )}
      <code className="cmd__text">{command}</code>
      <button type="button" className="btn" onClick={() => void copy()}>{status === 'copied' ? 'Copied' : 'Copy'}</button>
      {status === 'failed' && <p className="cmd__error">Couldn't copy: select the command and copy it by hand</p>}
    </section>
  )
}
