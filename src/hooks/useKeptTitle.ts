import { useEffect, useState } from 'react'
import type { TitleLayer } from '../core/types'

/** The title box that is open: the title as the box opened, and what is in it now. */
export interface Titling {
  layer: TitleLayer
  draft: TitleLayer
  isNew: boolean
  /** The box is back after the script was away: it leaves the focus where it is. */
  resumed?: boolean
}

const unsaved = ({ layer, draft }: Titling) =>
  draft.text !== layer.text || (draft.subtitle ?? '') !== (layer.subtitle ?? '') || draft.style !== layer.style

/** Where the open title box is kept while the script, which shows it, is not on screen. */
export interface KeptTitle {
  read(): Titling | null
  keep(titling: Titling | null): void
}

function holder(): KeptTitle {
  let held: Titling | null = null
  return {
    read: () => held,
    keep: (titling) => {
      held = titling
    },
  }
}

/**
 * A title box that outlives the script view, which goes away while the storyboard is shown. It is a plain holder, not
 * React state, so typing redraws nothing up here. Closing the tab asks first while the box holds something not saved.
 */
export function useKeptTitle(): KeptTitle {
  const [kept] = useState(holder)
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      const titling = kept.read()
      if (titling && unsaved(titling)) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [kept])
  return kept
}
