import { useCallback, useMemo } from 'react'
import { frameAt, isMedia, isTitle, opening, place, settled, shotsOf, shown } from '../core/layers'
import type { Placed } from '../core/layers'
import type { MediaLayer, TitleLayer } from '../core/types'
import { useProject } from '../state/useProject'
import { useEditWords } from './useEditWords'

/** The titles and B-roll the render would draw, where they land in the edit, and the frame of the reel at a time of it. */
export function usePlacedLayers() {
  const { doc, durations, settings, layers } = useProject().state
  const { fps, hook, popups } = settings
  const words = useEditWords()
  const shots = useMemo(() => shotsOf(doc.cuts, durations, fps), [doc.cuts, durations, fps])
  const placed = useMemo(() => {
    const frames = shots.reduce((sum, shot) => sum + shot.frames, 0)
    const drawn = shown(layers, popups).filter((layer) => isTitle(layer) || isMedia(layer))
    const all = settled([...opening(hook, words, fps, frames), ...place(drawn, shots, fps)], fps)
    return {
      titles: all.filter((p): p is Placed<TitleLayer> => isTitle(p.layer)),
      media: all.filter((p): p is Placed<MediaLayer> => isMedia(p.layer)),
    }
  }, [layers, popups, hook, words, shots, fps])
  const frameOf = useCallback((at: number) => frameAt(doc.cuts, durations, shots, fps, at), [doc.cuts, durations, shots, fps])
  return { ...placed, frameOf }
}

export type PlacedLayers = ReturnType<typeof usePlacedLayers>
