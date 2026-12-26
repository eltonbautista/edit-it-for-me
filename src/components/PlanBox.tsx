import { useEffect, useRef, useState } from 'react'
import { beforeSwitch, holdsUnsaved } from '../hooks/beforeSwitch'
import { useProject } from '../state/useProject'

/** How long typing must pause before plan.txt is written. */
export const PLAN_SAVE_DELAY_MS = 600

/** The editing plan for Claude: written here, saved to plan.txt, read by Claude from the folder. */
export function PlanBox() {
  const { store } = useProject()
  const [text, setText] = useState('')
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [status, setStatus] = useState<'saved' | 'saving' | 'error'>('saved')
  // The typing handler lives outside the effect, so the effect hands it `schedule` through a ref
  // (a ref is a Vue `ref` that does not re-render: here it holds a function, not a value to show).
  const writer = useRef<((next: string) => void) | null>(null)

  // Load plan.txt, then save what is typed. The cleanup is Vue's onUnmounted: it runs when the folder changes
  // or this box goes away, and writes any text still waiting for the pause, so a quick switch loses nothing.
  useEffect(() => {
    if (!store) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending: string | null = null
    let underWay = false

    let writing = Promise.resolve(true)
    /** Writes what is waiting, after any write under way. What could not be written is kept for the next try. */
    const write = () => {
      timer = undefined
      writing = writing.then(async () => {
        if (pending === null) return true
        const next = pending
        pending = null
        underWay = true
        try {
          await store.writePlan(next)
          if (alive && pending === null) setStatus('saved')
          return true
        } catch {
          pending ??= next
          if (alive) setStatus('error')
          return false
        } finally {
          underWay = false
        }
      })
      return writing
    }
    const writeNow = () => {
      clearTimeout(timer)
      return write()
    }
    beforeSwitch.add(writeNow)
    const release = holdsUnsaved(() => pending !== null || underWay)
    writer.current = (next) => {
      pending = next
      setStatus('saving')
      clearTimeout(timer)
      timer = setTimeout(() => void write(), PLAN_SAVE_DELAY_MS)
    }

    store.readPlan().then(
      (file) => {
        if (!alive) return
        setText(file?.text ?? '')
        setPhase('ready')
      },
      () => {
        if (alive) setPhase('failed')
      },
    )

    return () => {
      alive = false
      beforeSwitch.delete(writeNow)
      release()
      clearTimeout(timer)
      writer.current = null
      if (pending !== null) void store.writePlan(pending).catch(console.error)
    }
  }, [store])

  const change = (next: string) => {
    setText(next)
    writer.current?.(next)
  }

  return (
    <section className="plan">
      <div className="aside__head">Editing plan</div>
      <textarea
        aria-label="Editing plan"
        className="plan__text"
        placeholder={'What should the reel be? e.g. "Open on the boat, keep it under 30 s, drop the market scene."'}
        value={text}
        disabled={phase !== 'ready'}
        onChange={(event) => change(event.target.value)}
      />
      <p className={`plan__status${status === 'error' || phase === 'failed' ? ' plan__status--error' : ''}`}>
        {phase === 'failed'
          ? "Couldn't read plan.txt"
          : status === 'error'
            ? 'Not saved: plan.txt could not be written'
            : status === 'saving'
              ? 'Saving…'
              : 'Saved to plan.txt. Tell Claude to read it.'}
      </p>
    </section>
  )
}
