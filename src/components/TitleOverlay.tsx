import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onScreen, titleLines } from '../core/layers'
import type { TitleLayer } from '../core/types'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import type { PlacedLayers } from '../hooks/usePlacedLayers'
import { useProject } from '../state/useProject'

/** One title, drawn in CSS to the measures of layers.py. */
function Title({ layer }: { layer: TitleLayer }) {
  const { captions, captionPosition, captionLength, captionColor, aspect } = useProject().state.settings
  const box = useRef<HTMLDivElement>(null)
  const [across, down] = aspect.split(':').map(Number)
  // where the captions are, the title that wants the same place moves next to them
  const moved = captions && captionPosition === (layer.style === 'lower-third' ? 'bottom' : 'top')
  const classes = ['title', `title--${layer.style}`, down > across && 'title--tall', moved && 'title--moved', moved && captionLength === 'short' && 'title--by-short']

  // Like the render, a title too wide for the frame has its text made smaller until it fits.
  useLayoutEffect(() => {
    const outer = box.current
    const inner = outer?.firstElementChild as HTMLElement | null
    if (!outer || !inner) return
    outer.style.removeProperty('--shrink')
    const style = getComputedStyle(inner)
    const fixed = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) || 0
    const widest = Math.max(0, ...Array.from(inner.querySelectorAll<HTMLElement>('span'), (line) => line.offsetWidth))
    const room = outer.clientWidth - fixed
    if (widest > room && room > 0) outer.style.setProperty('--shrink', String(room / widest))
  })

  return (
    <div ref={box} className={classes.filter(Boolean).join(' ')}>
      <div className="title__box" style={{ borderColor: captionColor }}>
        {titleLines(layer).map(({ text, level }, i) => (
          <div key={i} className={`title__line${level}`} dir="auto">
            <span>{text}</span>
          </div>
        ))}
        {layer.style === 'headline' && <i className="title__rule" style={{ background: captionColor }} />}
      </div>
    </div>
  )
}

/** The titles at the player's position, the opening one too, placed as the render places them. */
export function TitleOverlay({ on: { titles, frameOf }, onTick }: { on: PlacedLayers; onTick: CutPlayerApi['onTick'] }) {
  // which are on screen, by their place in the list, as one string: it only redraws when that changes
  const [shown, setShown] = useState('')

  useEffect(
    () =>
      onTick((at) => {
        const frame = frameOf(at)
        setShown(frame === null ? '' : onScreen(titles, frame).map((p) => titles.indexOf(p)).join(' '))
      }),
    [onTick, frameOf, titles],
  )

  const places = shown.split(' ')
  return titles.filter((_, i) => places.includes(String(i))).map(({ layer }) => <Title key={layer.id} layer={layer} />)
}
