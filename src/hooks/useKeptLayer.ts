import { useEffect, useState } from 'react'
import { isCard } from '../core/cards'
import type { AngleLayer, MediaLayer, TitleLayer } from '../core/types'
import { holdsUnsaved } from './beforeSwitch'

/** What a box can write. */
export type BoxLayer = TitleLayer | MediaLayer | AngleLayer
const NAMES = { title: 'title', media: 'B-roll', angle: 'camera change' }
const nameOfBox = (layer: BoxLayer) => (isCard(layer) ? 'graphic' : NAMES[layer.kind])

/** The layer box that is open: the layer as the box opened, and what is in it now. */
export interface Writing {
  layer: BoxLayer
  draft: BoxLayer
  isNew: boolean
  /** The box is back after the script was away: it leaves the focus where it is. */
  resumed?: boolean
}

/** A second line left empty is the same as none. */
const written = (layer: BoxLayer) => JSON.stringify(layer.kind === 'title' ? { ...layer, subtitle: layer.subtitle ?? '' } : layer)
const unsaved = ({ layer, draft }: Writing) => written(draft) !== written(layer)

/** Before the box is taken away: asks first when what was typed in it would be lost. False: it stays. */
export function mayDrop(writing: Writing | null): boolean {
  if (!writing || !unsaved(writing)) return true
  return window.confirm(`The ${nameOfBox(writing.layer)} you are ${writing.isNew ? 'adding' : 'editing'} is not saved. Leave it and lose what you typed?`)
}

/** The boxes there are, for the provider, which can't see into them, to ask about before another folder opens. */
const boxes = new Set<KeptLayer>()
export const mayDropBoxes = () => [...boxes].every((kept) => mayDrop(kept.read()))

/** Where the open box is kept while the script, which shows it, is not on screen. */
export interface KeptLayer {
  read(): Writing | null
  keep(writing: Writing | null): void
}

function holder(): KeptLayer {
  let held: Writing | null = null
  return {
    read: () => held,
    keep: (writing) => {
      held = writing
    },
  }
}

/**
 * A title, B-roll or camera box that outlives the script view, which goes away while the storyboard is shown. It is a plain
 * holder, not React state, so typing redraws nothing up here. Closing the tab asks first while the box holds
 * something not saved.
 */
export function useKeptLayer(): KeptLayer {
  const [kept] = useState(holder)
  useEffect(() => {
    const release = holdsUnsaved(() => {
      const writing = kept.read()
      return writing !== null && unsaved(writing)
    })
    boxes.add(kept)
    return () => {
      release()
      boxes.delete(kept)
    }
  }, [kept])
  return kept
}
