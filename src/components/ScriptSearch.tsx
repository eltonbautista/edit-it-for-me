import { useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { findWords } from '../core/script'
import type { ScriptWord } from '../core/script'

interface ScriptSearchProps {
  words: ScriptWord[]
  /** The script's element: its data-w elements are the words, in the order of `words`. */
  root: RefObject<HTMLElement | null>
  /** Kept in the same bar, so it stays in reach down a long script. */
  children?: ReactNode
}

/**
 * Finds words and phrases in the script. Matches are marked on the elements themselves, so typing here re-renders
 * nothing but this box.
 */
export function ScriptSearch({ words, root, children }: ScriptSearchProps) {
  const [query, setQuery] = useState('')
  // the match moved to, by its first word, so an edit elsewhere doesn't move on to another one
  const [at, setAt] = useState<{ index: number; key: string | null }>({ index: 0, key: null })
  const matches = useMemo(() => findWords(words, query), [words, query])
  const kept = matches.findIndex((match) => match[0].key === at.key)
  const current = kept >= 0 ? kept : Math.min(at.index, matches.length - 1)

  useLayoutEffect(() => {
    if (matches.length === 0) return
    const spans = root.current?.querySelectorAll('[data-w]')
    const place = new Map(words.map((word, i) => [word.key, i]))
    const marked: Element[] = []
    matches.forEach((match, n) => {
      for (const word of match) {
        const span = spans?.[place.get(word.key) as number]
        if (!span) continue
        span.setAttribute('data-found', n === current ? 'current' : '')
        marked.push(span)
      }
    })
    return () => marked.forEach((span) => span.removeAttribute('data-found'))
  }, [matches, current, words, root])

  // Scrolls on a new search or a move, not when an edit changes the words. It runs after the marking above.
  useEffect(() => {
    root.current?.querySelector('[data-found="current"]')?.scrollIntoView?.({ block: 'center' })
  }, [query, current, root])

  const go = (step: number) => {
    if (matches.length === 0) return
    const index = (current + step + matches.length) % matches.length
    setAt({ index, key: matches[index][0].key })
  }
  const search = (text: string) => {
    setQuery(text)
    setAt({ index: 0, key: null })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') search('')
    else if (event.key === 'Enter') {
      event.preventDefault()
      go(event.shiftKey ? -1 : 1)
    }
  }

  const count = matches.length === 0 ? 'No matches' : `${current + 1} of ${matches.length}`
  return (
    <div className="search">
      <input type="search" aria-label="Search the script" placeholder="Search the script" value={query}
        onChange={(event) => search(event.target.value)} onKeyDown={onKeyDown} />
      <span className="search__count" role="status">{query && count}</span>
      <button type="button" className="btn" aria-label="Previous match" disabled={matches.length === 0} onClick={() => go(-1)}>↑</button>
      <button type="button" className="btn" aria-label="Next match" disabled={matches.length === 0} onClick={() => go(1)}>↓</button>
      {children}
    </div>
  )
}
