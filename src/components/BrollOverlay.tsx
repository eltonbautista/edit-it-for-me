import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { isCard } from '../core/cards'
import { nameOf } from '../core/clipName'
import { beside, brollAt, brollBox, frameSize, isPicture, keepOff, spotOf, widestLowerThird } from '../core/layers'
import type { Placed, Size, Strip } from '../core/layers'
import type { MediaLayer } from '../core/types'
import { useClipUrl } from '../hooks/useClipUrl'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import type { PlacedLayers } from '../hooks/usePlacedLayers'
import { useProject } from '../state/useProject'
import { boxStyle } from './boxStyle'
import { CardSketch } from './CardSketch'

/** Videos held open at once: the ones on screen, and if there is room the next one, loaded ahead. */
const MAX_VIDEOS = 2
/** How far a playing B-roll video may drift from the edit before it is moved back, in seconds. */
const DRIFT = 0.25
/** ROUND in render.py: the radius of a popup's corners, as a share of the frame's short side. */
const ROUND = 0.028

/** How wide a line is in the bold font the render draws titles with. */
function measured(text: string, size: number): number {
  const pen = document.createElement('canvas').getContext('2d')
  if (!pen) return Infinity // can't tell: keep clear of it
  pen.font = `bold ${size}px Arial, Helvetica, sans-serif`
  return pen.measureText(text).width
}

const keyOf = (p: Placed<MediaLayer>) => `${p.layer.id}\n${p.start}`

interface ItemProps {
  placed: Placed<MediaLayer>
  visible: boolean
  playing: boolean
  /** Text that a picture in the corner or a popup keeps clear of, and the render's size, to put it where the render does. */
  avoid: Strip[]
  frame: Size
  fps: number
  frameOf(at: number): number | null
  onTick: CutPlayerApi['onTick']
  onBroken(name: string): void
}

/** One B-roll video or picture over the player, muted: the voice carries on from the clip underneath. */
function Item({ placed: { layer, start }, visible, playing, avoid, frame, fps, frameOf, onTick, onBroken }: ItemProps) {
  const name = nameOf(layer.media)
  const url = useClipUrl(name, onBroken)
  const video = useRef<HTMLVideoElement>(null)
  const [size, setSize] = useState<Size | null>(null)
  const picture = isPicture(name)

  // the src is set by hand, so that it can be let go of when the element goes: a video holds a decoder
  useEffect(() => {
    const element = video.current
    if (!element || !url) return
    element.src = url
    return () => {
      element.removeAttribute('src')
      element.load()
    }
  }, [url])

  // keeps the video at the edit's position; `size` is here so that it looks again once the length is known
  useEffect(() => {
    const element = video.current
    if (!element || !url) return
    return onTick((at) => {
      const now = frameOf(at)
      const into = visible && now !== null ? Math.max(0, now - start) / fps : 0
      const end = Number.isFinite(element.duration) ? Math.max(0, element.duration - 0.04) : Infinity
      const due = Math.min(layer.from + into, end) // past its end the last frame is held, as in the render
      const runs = playing && visible && due < end
      if (Math.abs(element.currentTime - due) > (runs ? DRIFT : 0.5 / fps)) element.currentTime = due
      if (!runs) element.pause()
      else if (element.paused) element.play()?.catch(() => {})
    })
  }, [url, size, visible, playing, layer.from, start, fps, frameOf, onTick])

  if (!url) return null
  const { placement } = layer
  const small = placement === 'corner' || placement === 'popup'
  // a graphic is drawn for one shape of reel, and a short may be of another
  const misfit = size !== null && !small && Math.abs((size.width * frame.height) / (size.height * frame.width) - 1) > 0.02
  if (isCard(layer) && misfit) return visible ? <CardSketch layer={layer} frame={frame} avoid={avoid} /> : null

  // one that has a place of its own waits, unseen, until its shape is known
  const on = visible && (size !== null || placement === 'full')
  const hidden: CSSProperties = on ? {} : { visibility: 'hidden' }
  const box = size && brollBox(layer, size, frame, avoid)
  const raised = box !== null && placement !== 'corner'
  const short = Math.min(frame.width, frame.height)
  const shown = {
    className: `broll broll--${placement}${raised ? ' broll--boxed' : ''}`, 'data-media': layer.media, onError: () => onBroken(name),
    // whoever talks stands at this spot while it is on: app.css moves the player there
    'data-on': placement === 'behind' && on ? '' : undefined, 'data-spot': spotOf(layer) ?? undefined,
    style: {
      ...(box && boxStyle(box, frame)), ...hidden,
      ...(raised && { borderRadius: `${(Math.min(short * ROUND, Math.min(box.width, box.height) / 4) / short) * 100}cqmin` }),
    },
  }

  return (
    <>
      {placement === 'behind' && box && (picture ? <img className="broll broll--ground" alt="" src={url} style={hidden} /> : <div className="broll broll--ground" style={hidden} />)}
      {picture ? (
        <img {...shown} alt="" src={url} onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      ) : (
        <video {...shown} ref={video} muted playsInline preload="auto"
          onLoadedMetadata={(event) => {
            const { videoWidth: width, videoHeight: height } = event.currentTarget
            if (width && height) setSize({ width, height })
            else onBroken(name) // only its sound can be played here
          }} />
      )}
    </>
  )
}

interface BrollOverlayProps {
  on: PlacedLayers
  onTick: CutPlayerApi['onTick']
  playing: boolean
  /** Files already found to be missing or unplayable here. */
  broken: string[]
  onBroken(name: string): void
}

/** The B-roll and the graphics at the player's position, placed and timed as the render does it. */
export function BrollOverlay({ on: { titles, media, frameOf }, onTick, playing, broken, onBroken }: BrollOverlayProps) {
  const { settings, media: files, renderUrl } = useProject().state
  const { fps, aspect, resolution, captions, captionPosition, captionLength } = settings
  // a graphic whose drawing is not there is sketched
  const placed = useMemo(() => media.filter(({ layer }) => isCard(layer) || !broken.includes(nameOf(layer.media))), [media, broken])
  const frame = useMemo(() => frameSize(aspect, resolution), [aspect, resolution])
  const captionsAt = useMemo(() => (captions ? { position: captionPosition, length: captionLength } : null), [captions, captionPosition, captionLength])
  const strips = useMemo(() => keepOff(frame, captionsAt, widestLowerThird(titles.map((p) => p.layer), frame, measured)), [frame, captionsAt, titles])
  // which are wanted and which of those show, as one string: it only redraws when that changes
  const [wanted, setWanted] = useState('[]')

  useEffect(
    () =>
      onTick((at) => {
        const now = frameOf(at)
        if (now === null) return setWanted('[]')
        const on = brollAt(placed, now)
        const next = placed.filter((p) => p.start > now).sort((a, b) => a.start - b.start)[0]
        let videos = 0
        const kept = (next ? [...on, next] : on).filter((p) => isPicture(p.layer.media) || ++videos <= MAX_VIDEOS)
        setWanted(JSON.stringify(kept.map((p) => [keyOf(p), on.includes(p)])))
      }),
    [onTick, frameOf, placed],
  )

  const visible = new Map(JSON.parse(wanted) as [string, boolean][])
  return placed
    .filter((p) => visible.has(keyOf(p)))
    .map((p) => {
      const { layer } = p
      const on = visible.get(keyOf(p))!
      const avoid = layer.placement === 'popup' ? beside(p, titles, frame, captionsAt, measured) : strips
      const name = nameOf(layer.media)
      if (isCard(layer) && (!files.includes(name) || broken.includes(name))) {
        return on && <CardSketch key={keyOf(p)} layer={layer} frame={frame} avoid={avoid} />
      }
      // a render may have drawn a graphic again, into the same file
      return (
        <Item key={[keyOf(p), layer.media, isCard(layer) && renderUrl].join('\n')} placed={p} visible={on} playing={playing} avoid={avoid}
          frame={frame} fps={fps} frameOf={frameOf} onTick={onTick} onBroken={onBroken} />
      )
    })
}
