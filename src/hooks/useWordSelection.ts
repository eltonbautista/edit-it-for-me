import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import type { ScriptWord } from '../core/script'

/**
 * A selection over the script's words, held as two cursor positions: 0 is before the first word, words.length after
 * the last. `words` is the list the positions refer to; null means "whatever list comes next" (see place).
 */
interface Stored {
  anchor: number
  focus: number
  words: ScriptWord[] | null
}

/** The selection carried over to a new list of words, or null when its positions no longer mean the same place. */
function follow(stored: Stored, words: ScriptWord[]): Stored | null {
  const before = stored.words
  if (!before) return { ...stored, words }
  const from = Math.min(stored.anchor, stored.focus)
  const to = Math.max(stored.anchor, stored.focus)
  // a range must still cover the same words; a cursor must still follow the same one
  for (let i = from === to ? Math.max(from - 1, 0) : from; i < to; i++) {
    if (before[i]?.key !== words[i]?.key) return null
  }
  return { ...stored, words }
}

/** Where in the script (counting words) the element is, or -1 when it is not a word (or is a word's edit box). */
export function wordAt(root: Element, target: EventTarget): number {
  const span = (target as Element).closest('input') ? null : (target as Element).closest('[data-w]')
  return span ? Array.prototype.indexOf.call(root.querySelectorAll('[data-w]'), span) : -1
}

/**
 * The script's own selection, in place of the browser's: click to place the cursor, drag or Shift+click to select,
 * arrows to move and Shift+arrows to extend. Words are the elements marked data-w, in the order of `words`.
 * from and to are -1 when there is no cursor, and equal when there is a cursor but nothing selected.
 */
export function useWordSelection(words: ScriptWord[]) {
  const [stored, setStored] = useState<Stored | null>(null)
  // Setting state while rendering is React's version of a Vue watch on `words` that runs before the screen updates.
  if (stored && stored.words !== words) setStored(follow(stored, words))

  const limit = (at: number) => Math.min(Math.max(at, 0), words.length)
  const anchor = stored ? limit(stored.anchor) : -1
  const focus = stored ? limit(stored.focus) : -1
  const from = Math.min(anchor, focus)
  const to = Math.max(anchor, focus)
  const selected = useMemo(() => words.slice(from, to), [words, from, to])

  const select = (nextAnchor: number, nextFocus: number) => setStored({ anchor: nextAnchor, focus: nextFocus, words })
  /** Puts the cursor where it belongs once the edit being dispatched has changed the words. */
  const place = (at: number) => setStored({ anchor: at, focus: at, words: null })

  // A ref holds a value that doesn't redraw anything when it changes, like a plain variable in Vue's setup().
  const dragStart = useRef<number | null>(null)
  useEffect(() => {
    const stop = () => (dragStart.current = null)
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [])

  const onMouseDown = (event: MouseEvent<HTMLElement>) => {
    const i = wordAt(event.currentTarget, event.target)
    if (event.button !== 0 || i < 0) return
    event.preventDefault() // no native text selection; which also means focusing by hand
    event.currentTarget.focus({ preventScroll: true })
    if (event.shiftKey && stored) select(anchor, i >= anchor ? i + 1 : i)
    else if (event.detail === 2) select(i, i + 1)
    else {
      dragStart.current = i
      select(i, i)
    }
  }

  const onMouseOver = (event: MouseEvent<HTMLElement>) => {
    const start = dragStart.current
    if (start === null) return
    const i = wordAt(event.currentTarget, event.target)
    if (i < 0) return
    if (i === start) select(start, start)
    else if (i > start) select(start, i + 1)
    else select(start + 1, i)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const mod = event.metaKey || event.ctrlKey
    if (mod && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      return select(0, words.length)
    }
    if (event.key === 'Escape') return setStored(null)
    if (mod || event.altKey || !event.key.startsWith('Arrow')) return
    event.preventDefault()

    const spans = event.currentTarget.querySelectorAll('[data-w]')
    const starts = () => Array.from(spans, (span, i) => (span.hasAttribute('data-first') ? i : -1)).filter((i) => i >= 0)
    // in a paragraph that reads from the right, the next word is the one to the left
    const at = spans[Math.min(Math.max(focus, 0), spans.length - 1)]
    const rtl = at !== undefined && getComputedStyle(at).direction === 'rtl'
    const forward = event.key === (rtl ? 'ArrowLeft' : 'ArrowRight') || event.key === 'ArrowDown'
    const collapsing = from !== to && !event.shiftKey
    let next: number
    if (!stored) next = 0
    else if (event.key === 'ArrowUp') next = starts().findLast((i) => i < focus) ?? 0
    else if (event.key === 'ArrowDown') next = starts().find((i) => i > focus) ?? words.length
    else if (collapsing) next = forward ? to : from
    else next = limit(focus + (forward ? 1 : -1))

    select(event.shiftKey && stored ? anchor : next, next)
    spans[Math.min(next, spans.length - 1)]?.scrollIntoView?.({ block: 'nearest' })
  }

  return { from, to, selected, place, handlers: { onMouseDown, onMouseOver, onKeyDown } }
}
