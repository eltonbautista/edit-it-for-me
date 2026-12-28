import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'

/** The words scrolling past while recording, from the top each time. */
function Reading({ text, speed, size }: { text: string; speed: number; size: number }) {
  const box = useRef<HTMLDivElement>(null)
  // where the person asked to have motion reduced, it waits to be told to start
  const [running, setRunning] = useState(() => !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

  useEffect(() => {
    const element = box.current
    if (!element || !running) return
    let at = element.scrollTop // kept apart: the element rounds what it is given
    let before: number | null = null
    let frame = 0
    const step = (now: number) => {
      if (Math.abs(element.scrollTop - at) > 2) at = element.scrollTop // scrolled by hand: carry on from there
      // a tab that was out of sight doesn't jump ahead when it comes back
      if (before !== null) at += (Math.min(now - before, 100) / 1000) * speed
      before = now
      element.scrollTop = at
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [running, speed])

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation() // or the player would take it too
    setRunning((was) => !was)
  }

  return (
    <>
      <div ref={box} className="prompter__text" style={{ fontSize: size }} role="region" aria-label="Teleprompter" tabIndex={0}
        onKeyDown={onKeyDown}>
        {text}
      </div>
      <button type="button" className="btn" onClick={() => setRunning((was) => !was)}>
        {running ? 'Pause scrolling' : 'Start scrolling'}
      </button>
    </>
  )
}

/** What was typed last, and in which folder: this panel is made anew when another version is opened. */
const kept = { folder: '', text: '' }

/** A script to read from while recording. It is kept only while the folder is open: nothing is written anywhere. */
export function Teleprompter({ folder, recording }: { folder: string; recording: boolean }) {
  const [text, setText] = useState(kept.folder === folder ? kept.text : '')
  const [speed, setSpeed] = useState(30)
  const [size, setSize] = useState(22)

  return (
    <div className="prompter">
      {!recording && (
        <label className="prompter__write">
          <span>Teleprompter text</span>
          <textarea className="plan__text" value={text} placeholder="Paste what you want to say. It scrolls while you record."
            onChange={(event) => {
              Object.assign(kept, { folder, text: event.target.value })
              setText(event.target.value)
            }} />
        </label>
      )}
      {recording && text.trim() && <Reading text={text} speed={speed} size={size} />}
      <label className="opt">
        <span>Speed</span>
        <input type="range" min={5} max={120} step={5} value={speed} onChange={(event) => setSpeed(Number(event.target.value))} />
      </label>
      <label className="opt">
        <span>Text size</span>
        <input type="range" min={14} max={48} step={2} value={size} onChange={(event) => setSize(Number(event.target.value))} />
      </label>
    </div>
  )
}
