import { useEffect, useState } from 'react'
import { buildCommand } from '../core/command'
import { useProject } from '../state/useProject'

/** The reel_maker.py command for the current settings, ready to paste into the terminal. */
export function CommandBox() {
  const { state } = useProject()
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const command = buildCommand(state.settings, { folder: state.storeName })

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
      <code className="cmd__text">{command}</code>
      <button type="button" className="btn" onClick={() => void copy()}>{status === 'copied' ? 'Copied' : 'Copy'}</button>
      {status === 'failed' && <p className="cmd__error">Couldn't copy: select the command and copy it by hand</p>}
    </section>
  )
}
