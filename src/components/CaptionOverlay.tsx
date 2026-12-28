import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { groupWords, separator, withoutStop, wrap } from '../core/captions'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useEditWords } from '../hooks/useEditWords'
import { useProject } from '../state/useProject'

/** The caption at the player's position, drawn in CSS to look like the ones captions.py burns into the render. */
export function CaptionOverlay({ onTick }: { onTick: CutPlayerApi['onTick'] }) {
  const { settings } = useProject().state
  const words = useEditWords()
  const short = settings.captionLength === 'short'
  const captions = useMemo(() => groupWords(words, settings.captionLength), [words, settings.captionLength])
  const [shown, setShown] = useState(-1)
  const [lit, setLit] = useState(0) // the word of it being said
  const box = useRef<HTMLDivElement>(null)

  useEffect(
    () =>
      onTick((at) => {
        const index = captions.findLastIndex((c) => c.start <= at + 0.001)
        const caption = captions[index]
        if (!caption || at >= caption.end) return setShown(-1)
        setShown(index)
        setLit(caption.words.findLastIndex((w, i) => i === 0 || w.start <= at + 0.001))
      }),
    [onTick, captions],
  )

  const caption = captions[shown]

  // Like the render, a caption too wide for the frame is made smaller until it fits.
  useLayoutEffect(() => {
    const outer = box.current
    const inner = outer?.firstElementChild as HTMLElement | null
    if (!outer || !inner) return
    outer.style.removeProperty('--shrink')
    const room = outer.clientWidth - 2 * parseFloat(getComputedStyle(outer).paddingLeft)
    if (inner.offsetWidth > room && room > 0) outer.style.setProperty('--shrink', String(room / inner.offsetWidth))
  })

  if (!caption) return null
  const pieces = caption.words.flatMap((word, index) => word.text.split(' ').map((text) => ({ text, index })))
  if (short) pieces[pieces.length - 1].text = withoutStop(pieces[pieces.length - 1].text)
  const rest = [...pieces]
  const lines = short ? [pieces] : wrap(pieces.map((piece) => piece.text)).map((line) => rest.splice(0, line.length))
  const [across, down] = settings.aspect.split(':').map(Number)
  const classes = ['caption', `caption--${settings.captionPosition}`, `caption--${settings.captionStyle}`, down > across && 'caption--tall', short && 'caption--short']

  return (
    <div ref={box} className={classes.filter(Boolean).join(' ')}>
      <div className="caption__text">
        {lines.map((line, row) => (
          <div key={row} dir="auto">
            {line.map(({ text, index }, i) => (
              <span key={i} style={settings.captionStyle === 'highlight' && index === lit ? { color: settings.captionColor } : undefined}>
                {i > 0 && separator(line[i - 1].text, text)}
                {text}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
