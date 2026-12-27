import type { CSSProperties } from 'react'
import { cardInks } from '../core/cards'
import type { CardLayer } from '../core/cards'
import { brollBox, cardSpace, spotOf } from '../core/layers'
import type { Size, Strip } from '../core/layers'
import { printable } from '../core/playback'
import { useProject } from '../state/useProject'
import { boxStyle } from './boxStyle'

/** All in hundredths of the width a graphic has, about as cards.py has them: the letters of its lines, by its kind, */
const SIZES = { number: 9, emoji: 10, words: 14, list: 8, steps: 8, versus: 10, quote: 9, chat: 7.5, search: 7 }
/** those of the number or the emoji itself, and the edge round the words of a popup. */
const BIG = 32
const EDGE = 6
/** How wide a letter is on average, and how high a line, as shares of the letters' size. */
const LETTER = 0.56
const LINE = 1.25

/**
 * A graphic that the render has not drawn yet, or has in another shape: its words, where they will be and about as
 * large.
 */
export function CardSketch({ layer, frame, avoid }: { layer: CardLayer; frame: Size; avoid: Strip[] }) {
  const { captionColor } = useProject().state.settings
  const inks = cardInks(captionColor)
  const { placement, card } = layer
  const { look } = card
  const space = cardSpace(frame, layer)
  const popup = placement === 'popup' || placement === 'corner'
  const unit = Math.min(space.width / 100, space.height / (popup ? 52 : 72))
  const edge = popup ? EDGE : 0
  const width = space.width / unit - 2 * edge

  const lines = card.lines.map(printable).filter((line) => line || look === 'list').map((text, i) => {
    const big = i === 0 && (look === 'number' || look === 'emoji')
    const across = LETTER * Math.max(1, [...text].length)
    const size = Math.min(big ? BIG : SIZES[look], ((big ? 1 : 2) * width) / across) // over two lines at most
    return { text, size, high: LINE * size * Math.ceil((across * size) / width - 0.01) }
  })
  const all = lines.reduce((sum, line) => sum + line.high, 0)
  const fit = Math.min(1, (space.height / unit - 2 * edge) / all)
  // a popup is as high as it has to be, and made smaller where a title leaves it little room
  const box = popup ? brollBox(layer, { width: space.width, height: (all * fit + 2 * edge) * unit }, frame, avoid) : null
  const scale = (fit * unit * (box ? box.width / space.width : 1) * 100) / Math.min(frame.width, frame.height)

  return (
    <div className={`broll broll--${placement} sketch sketch--${look}${popup ? ' broll--boxed' : ''}`} data-on="" data-spot={spotOf(layer) ?? undefined}
      style={{ '--accent': captionColor, '--on-accent': inks.on, '--bright': inks.bright, ...(box && boxStyle(box, frame)) } as CSSProperties}>
      <div className="sketch__words" style={popup ? undefined : boxStyle(space, frame)}>
        {lines.map(({ text, size }, i) => (
          <div key={i} className="sketch__line" dir="auto" style={{ fontSize: `${size * scale}cqmin` }}>{text}</div>
        ))}
      </div>
    </div>
  )
}
