import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { nameOf } from '../core/clipName'
import { brollAt, cornerBox, frameAt, frameSize, isMedia, isPicture, isTitle, keepOff, place, shotsOf, widestLowerThird } from '../core/layers'
import type { Placed, Size, Strip } from '../core/layers'
import type { MediaLayer } from '../core/types'
import { useClipUrl } from '../hooks/useClipUrl'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useProject } from '../state/useProject'

/** Videos held open at once: the ones on screen, and if there is room the next one, loaded ahead. */
const MAX_VIDEOS = 2
/** How far a playing B-roll video may drift from the edit before it is moved back, in seconds. */
const DRIFT = 0.25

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
  /** Text a corner picture keeps clear of, and the render's size, to put it where the render does. */
  strips: Strip[]
  frame: Size
  fps: number
  frameOf(at: number): number | null
  onTick: CutPlayerApi['onTick']
  onBroken(name: string): void
}

/** One B-roll video or picture over the player, muted: the voice carries on from the clip underneath. */
function Item({ placed: { layer, start }, visible, playing, strips, frame, fps, frameOf, onTick, onBroken }: ItemProps) {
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
  const style: CSSProperties = {}
  if (layer.placement === 'corner' && size) {
    const box = cornerBox(frame, size.width, size.height, strips)
    Object.assign(style, {
      left: `${(box.x / frame.width) * 100}%`, top: `${(box.y / frame.height) * 100}%`,
      width: `${(box.width / frame.width) * 100}%`, height: `${(box.height / frame.height) * 100}%`,
    })
  }
  // a corner picture waits, unseen, until its shape is known
  if (!visible || (layer.placement === 'corner' && !size)) style.visibility = 'hidden'
  const shown = { className: `broll broll--${layer.placement}`, 'data-media': layer.media, style, onError: () => onBroken(name) }

  return picture ? (
    <img {...shown} alt="" src={url} onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
  ) : (
    <video {...shown} ref={video} muted playsInline preload="auto"
      onLoadedMetadata={(event) => {
        const { videoWidth: width, videoHeight: height } = event.currentTarget
        if (width && height) setSize({ width, height })
        else onBroken(name) // only its sound can be played here
      }} />
  )
}

interface BrollOverlayProps {
  onTick: CutPlayerApi['onTick']
  playing: boolean
  /** Files already found to be missing or unplayable here. */
  broken: string[]
  onBroken(name: string): void
}

/** The B-roll at the player's position, placed and timed as the render does it. */
export function BrollOverlay({ onTick, playing, broken, onBroken }: BrollOverlayProps) {
  const { doc, durations, settings, layers } = useProject().state
  const { fps, aspect, resolution, captions, captionPosition, captionLength } = settings
  const shots = useMemo(() => shotsOf(doc.cuts, durations, fps), [doc.cuts, durations, fps])
  const placed = useMemo(
    () => place(layers.filter(isMedia).filter((layer) => !broken.includes(nameOf(layer.media))), shots, fps),
    [layers, broken, shots, fps],
  )
  const frame = useMemo(() => frameSize(aspect, resolution), [aspect, resolution])
  const lowerThird = useMemo(
    () => widestLowerThird(place(layers.filter(isTitle), shots, fps).map((p) => p.layer), frame, measured),
    [layers, shots, fps, frame],
  )
  const strips = useMemo(() => keepOff(frame, captions ? { position: captionPosition, length: captionLength } : null, lowerThird), [frame, captions, captionPosition, captionLength, lowerThird])
  const frameOf = useCallback((at: number) => frameAt(doc.cuts, durations, shots, fps, at), [doc.cuts, durations, shots, fps])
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
    .map((p) => (
      <Item key={`${keyOf(p)}\n${p.layer.media}`} placed={p} visible={visible.get(keyOf(p))!} playing={playing} strips={strips}
        frame={frame} fps={fps} frameOf={frameOf} onTick={onTick} onBroken={onBroken} />
    ))
}
