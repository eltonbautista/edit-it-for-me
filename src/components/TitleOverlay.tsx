import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { frameAt, isTitle, onScreen, place, shotsOf, titleLines } from '../core/layers'
import type { TitleLayer } from '../core/types'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useProject } from '../state/useProject'

/** One title, drawn in CSS to the measures of layers.py. */
function Title({ layer }: { layer: TitleLayer }) {
  const { captions, captionPosition, captionColor, aspect } = useProject().state.settings
  const box = useRef<HTMLDivElement>(null)
  const [across, down] = aspect.split(':').map(Number)
  // where the captions are, the title that wants the same place moves next to them
  const moved = captions && captionPosition === (layer.style === 'headline' ? 'top' : 'bottom')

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
    <div ref={box} className={`title title--${layer.style}${down > across ? ' title--tall' : ''}${moved ? ' title--moved' : ''}`}>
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

/** The titles at the player's position, placed as the render places them. */
export function TitleOverlay({ onTick }: { onTick: CutPlayerApi['onTick'] }) {
  const { doc, durations, settings, layers } = useProject().state
  const { fps } = settings
  const titles = useMemo(() => layers.filter(isTitle), [layers])
  const shots = useMemo(() => shotsOf(doc.cuts, durations, fps), [doc.cuts, durations, fps])
  const placed = useMemo(() => place(titles, shots, fps), [titles, shots, fps])
  // the ids on screen, as one string: it only redraws when they change
  const [shown, setShown] = useState('')

  useEffect(
    () =>
      onTick((at) => {
        const frame = frameAt(doc.cuts, durations, shots, fps, at)
        setShown(frame === null ? '' : onScreen(placed, frame).map((p) => p.layer.id).join('\n'))
      }),
    [onTick, doc.cuts, durations, shots, fps, placed],
  )

  const ids = shown.split('\n')
  return titles.filter((layer) => ids.includes(layer.id)).map((layer) => <Title key={layer.id} layer={layer} />)
}
