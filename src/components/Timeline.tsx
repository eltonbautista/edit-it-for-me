import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { knownLengths } from '../core/cleanup'
import { clipName, durationOf, nameOf } from '../core/clipName'
import { lookup } from '../core/lookup'
import { cutSeconds, locate } from '../core/playback'
import { formatTime } from '../core/time'
import { canTrim, frameStep, layout, peaksFor, trimEdge } from '../core/timeline'
import type { Block, Side } from '../core/timeline'
import type { Cut, Transcript } from '../core/types'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useProject } from '../state/useProject'

/** The most the strip can be zoomed in. */
const MAX_PX_PER_SECOND = 200
const HEIGHT = 64
/** The widest a cut's edge is to take hold of; a block narrower than MIN_HANDLES px has none for the mouse. */
const HANDLE = 8
const MIN_HANDLES = 12
/** A press that moves this many px or less is a click. A drag counts from there, so the edge does not jump. */
const CLICK = 3

/** One edge of one cut. */
interface Edge {
  id: string
  side: Side
}

/** An edge being dragged. Nothing changes until it is let go. */
interface Drag extends Edge {
  /** The cut list the drag started on: with any other, the drag is off. */
  cuts: Cut[]
  /** Where the pointer was in the strip when it took hold, and is now. */
  from: number
  to: number
}

/** Where a cut's edge is in its clip; an end written past the clip's is where the clip ends. */
function edgeAt(cut: Cut, side: Side, durations: Record<string, number>): number | undefined {
  if (side === 'start') return cut.start
  const seconds = cutSeconds(cut, durations)
  return seconds === undefined ? undefined : cut.start + seconds
}

interface Props {
  playing: boolean
  onTick: CutPlayerApi['onTick']
  /** Play from this time of this cut's clip. */
  onSeek(cutIndex: number, time: number): void
}

/** Colours come from the stylesheet, so the canvas matches the app. */
const colour = (element: Element, name: string) => getComputedStyle(element).getPropertyValue(name).trim()

/** Draws the blocks that show between `left` and `left + width` of the strip, and nothing else. */
function draw(
  canvas: HTMLCanvasElement, blocks: Block[], cuts: Cut[], scale: number, left: number, width: number,
  transcriptOf: (file: string) => Transcript | undefined, missing: (file: string) => boolean,
) {
  const context = canvas.getContext('2d')
  if (!context) return
  const dpr = window.devicePixelRatio || 1 // as many canvas pixels as the screen has, so it is sharp
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(HEIGHT * dpr)
  context.setTransform(dpr, 0, 0, dpr, 0, 0)
  const [panel, soft, ink, quiet, line] = ['--pn', '--bg', '--t2', '--t3', '--ln'].map((name) => colour(canvas, name))
  context.font = `600 11px ${colour(canvas, '--font-ui')}`
  context.textBaseline = 'top'

  for (const { cutIndex, x, width: across } of blocks) {
    const cut = cuts[cutIndex]
    const at = x - left
    context.fillStyle = cutIndex % 2 ? soft : panel
    context.fillRect(at, 0, across, HEIGHT)

    const first = Math.max(0, Math.floor(-at))
    const last = Math.min(Math.ceil(across), Math.ceil(width - at))
    const transcript = transcriptOf(cut.file)
    const part = { ...cut, start: cut.start + first / scale, end: cut.start + last / scale }
    const peaks = last > first ? peaksFor(part, transcript, last - first) : []
    context.fillStyle = quiet
    peaks.forEach((peak, i) => {
      const tall = Math.max(1, (peak / 100) * (HEIGHT - 20))
      context.fillRect(at + first + i, 16 + (HEIGHT - 20 - tall) / 2, 1, tall)
    })

    context.fillStyle = line
    if (across > 3) context.fillRect(at + across - 1, 0, 1, HEIGHT) // on thinner blocks the lines would hide the sound
    if (across < 20) continue
    const note = missing(cut.file) ? 'clip missing' : transcript?.peaks.length ? '' : 'no waveform'
    context.save()
    context.beginPath()
    context.rect(at, 0, across - 4, HEIGHT)
    context.clip()
    context.fillStyle = ink
    // the name stays at the left of the screen while its block is scrolled past
    context.fillText([cutIndex + 1, cut.file, note].filter(Boolean).join(' · '), Math.max(at, 0) + 6, 3)
    context.restore()
  }
}

/**
 * The edit as a strip of its cuts with their sound, a playhead and edges to trim by. Only what is on screen is drawn
 * or made into elements, so an hour of cuts stays quick.
 */
export function Timeline({ playing, onTick, onSeek }: Props) {
  const { state, dispatch } = useProject()
  const { doc, durations, transcripts, clips, settings, readOnly, conflict } = state
  const cuts = doc.cuts
  const blocked = readOnly || conflict !== null

  const scroller = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const playhead = useRef<HTMLDivElement>(null)
  // What is on screen of the strip. The width is measured once there is an element; until then, a likely one.
  const [view, setView] = useState({ left: 0, width: 800 })
  const [zoom, setZoom] = useState(0) // 0 fits the whole edit, 1 is MAX_PX_PER_SECOND
  const [active, setActive] = useState<Edge | null>(null)
  const [focused, setFocused] = useState(false)
  const [drag, setDrag] = useState<Drag | null>(null)
  const present = cuts.length > 0

  const transcriptOf = (file: string) => {
    const name = clipName(file)
    return name === null ? undefined : lookup(transcripts, name)
  }
  const lengths = useMemo(() => knownLengths(cuts, transcripts, durations), [cuts, transcripts, durations])
  const seconds = useMemo(() => layout(cuts, lengths, 1).reduce((sum, block) => sum + block.width, 0), [cuts, lengths])
  const fit = Math.min(view.width / (seconds || 1), MAX_PX_PER_SECOND)
  const scale = fit * (MAX_PX_PER_SECOND / fit) ** zoom
  const blocks = useMemo(() => layout(cuts, lengths, scale), [cuts, lengths, scale])
  const last = blocks.at(-1)
  const total = last ? last.x + last.width : 0

  // A drag belongs to the list it started on. Set while rendering, so it can't come back.
  if (drag && (drag.cuts !== cuts || blocked)) setDrag(null)

  /** The edge's new value while it is dragged, and where that puts it in the strip. */
  const dragged = () => {
    const index = drag ? cuts.findIndex((cut) => cut.id === drag.id) : -1
    if (!drag || index < 0 || drag.cuts !== cuts) return null
    const cut = cuts[index]
    const duration = durationOf(durations, cut.file)
    const was = edgeAt(cut, drag.side, durations) ?? 0
    const by = drag.to - drag.from
    const moved = Math.sign(by) * Math.max(0, Math.abs(by) - CLICK)
    const patch = moved ? trimEdge(cut, drag.side, Math.round((was + moved / scale) * 100) / 100, duration) : null
    const now = patch ? ('start' in patch ? patch.start : patch.end) : was
    const block = blocks[index]
    const x = block.x + (drag.side === 'start' ? 0 : block.width) + (now - was) * scale
    return { index, patch, now, x, was: x - (now - was) * scale }
  }
  const held = dragged()

  // The listeners are on the window while a drag runs, and read it from this ref, which is never a render behind.
  const release = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    release.current = () => {
      if (held?.patch) dispatch({ type: 'edit', edit: { op: 'trim', index: held.index, patch: held.patch }, on: cuts })
    }
  })
  const dragging = drag !== null
  useEffect(() => {
    if (!dragging) return
    const stop = () => setDrag(null)
    const move = (event: PointerEvent) => {
      if (event.buttons === 0) return stop() // let go somewhere we did not hear of it
      const to = event.clientX + (scroller.current?.scrollLeft ?? 0)
      // drawn at once, so that letting go finds this position even if it follows straight on
      flushSync(() => setDrag((now) => now && { ...now, to }))
    }
    const up = () => {
      release.current()
      stop()
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      stop()
    }
    const listeners = { pointermove: move, pointerup: up, pointercancel: stop, keydown: onKey }
    for (const [type, listener] of Object.entries(listeners)) window.addEventListener(type, listener as EventListener)
    return () => {
      for (const [type, listener] of Object.entries(listeners)) window.removeEventListener(type, listener as EventListener)
    }
  }, [dragging])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => {
      const width = element.clientWidth
      setView((was) => (width === 0 || (was.width === width && was.left === element.scrollLeft) ? was : { left: element.scrollLeft, width }))
    }
    measure()
    if (!window.ResizeObserver) return // jsdom has none
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [present])

  // Zooming keeps the same moment in the middle: of the playhead if it is on screen, else of the view.
  const scaled = useRef(scale)
  const headAt = useRef(0) // the playhead's x
  useLayoutEffect(() => {
    const element = scroller.current
    const before = scaled.current
    scaled.current = scale
    if (!element || before === scale) return
    const shown = headAt.current - view.left
    const offset = shown >= 0 && shown <= view.width ? shown : view.width / 2
    element.scrollLeft = ((view.left + offset) / before) * scale - offset
    setView((was) => ({ ...was, left: element.scrollLeft })) // before anything is painted
  }, [scale, view])

  // The playhead is moved on the element itself, so nothing renders while it plays.
  const seen = useRef<{ cutId: string; time: number; at: number } | null>(null)
  const move = (at: number) => {
    const spot = locate(cuts, durations, at)
    const block = blocks[spot ? spot.cutIndex : blocks.length - 1]
    const head = playhead.current
    const element = scroller.current
    if (!block || !head || !element) return
    const x = block.x + (spot ? Math.min((spot.time - cuts[block.cutIndex].start) * scale, block.width) : block.width)
    head.style.transform = `translateX(${x}px)`
    const inView = (where: number) => where >= element.scrollLeft && where <= element.scrollLeft + element.clientWidth - 2
    const was = seen.current
    const wasShown = inView(headAt.current)
    headAt.current = x
    const cutId = spot ? cuts[spot.cutIndex].id : ''
    const time = spot ? spot.time : 0
    seen.current = { cutId, time, at }
    // Follow a seek, and playing that runs off screen. Not an edit, and not playing the person has scrolled from.
    const moved = was !== null && (was.cutId !== cutId || was.time !== time)
    if (moved && !inView(x) && !dragging && (!playing || wasShown || Math.abs(at - was.at) > 1)) {
      element.scrollLeft = x - element.clientWidth / 10
    }
  }
  // The player tells of new cuts from its own effect, which runs after this component's: the listener must have them.
  const latest = useRef(move)
  useLayoutEffect(() => {
    latest.current = move
  })
  useLayoutEffect(() => onTick((at) => latest.current(at)), [onTick])
  // New blocks move the playhead too. onTick tells where it is at once; the listener is not kept.
  useEffect(() => void onTick((at) => latest.current(at))(), [onTick, blocks])

  // the edge that Tab reaches: the last one used, or the first
  const tabStop: Edge = active && cuts.some((cut) => cut.id === active.id) ? active : { id: cuts[0]?.id ?? '', side: 'start' }
  const activeIndex = cuts.findIndex((cut) => cut.id === tabStop.id)

  // Page Up and Down may go to an edge that has no element yet, so it takes the focus once it is drawn.
  const wantFocus = useRef(false)
  const handles = useRef(new Map<Side, HTMLDivElement>())
  useLayoutEffect(() => {
    if (!wantFocus.current) return
    wantFocus.current = false
    handles.current.get(tabStop.side)?.focus()
  })
  // A trim by keyboard can push the edge off screen.
  useLayoutEffect(() => {
    const edge = handles.current.get(tabStop.side)
    if (edge && edge === document.activeElement) edge.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [blocks, tabStop.side])

  /** Not during a conflict, not for a clip that is gone, and only where the limits are known. */
  const canMove = (cut: Cut, side: Side) =>
    !blocked && clips.includes(nameOf(cut.file)) && canTrim(cut, side, durationOf(durations, cut.file))

  /** The cut and side of the key that is held down, when its first press moved something. */
  const repeating = useRef('')
  const onEdgeKey = (event: KeyboardEvent, index: number, side: Side) => {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    const at = index * 2 + (side === 'start' ? 0 : 1)
    const to = { PageUp: at - 1, PageDown: at + 1, Home: 0, End: cuts.length * 2 - 1 }[event.key]
    if (to !== undefined) {
      event.preventDefault()
      const next = Math.min(Math.max(to, 0), cuts.length * 2 - 1)
      wantFocus.current = true
      setActive({ id: cuts[next >> 1].id, side: next % 2 ? 'end' : 'start' })
      return
    }
    const frames = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
    if (frames === undefined) return
    event.preventDefault()
    const cut = cuts[index]
    const duration = durationOf(durations, cut.file)
    const was = edgeAt(cut, side, durations) ?? 0
    const patch = canMove(cut, side) ? trimEdge(cut, side, frameStep(was, frames, settings.fps), duration) : null
    const name = `${cut.id}:${side}`
    const again = event.repeat && repeating.current === name
    if (!event.repeat) repeating.current = patch ? name : ''
    if (patch) dispatch({ type: 'edit', edit: { op: 'trim', index, patch }, on: cuts, again })
  }

  const take = (event: ReactPointerEvent<HTMLDivElement>, edge: Edge, cut: Cut) => {
    event.stopPropagation() // the track would seek
    if (event.button !== 0) return
    event.preventDefault() // no text selection; which also keeps the focus from moving, so move it here
    event.currentTarget.focus({ preventScroll: true })
    if (!canMove(cut, edge.side)) return
    const at = event.clientX + (scroller.current?.scrollLeft ?? 0)
    setDrag({ ...edge, cuts, from: at, to: at })
  }

  const seek = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left
    const block = blocks.findLast((each) => each.x <= x)
    if (!block) return
    const cut = cuts[block.cutIndex]
    onSeek(block.cutIndex, cut.start + Math.min(Math.max(x - block.x, 0), block.width - 1) / scale)
  }

  // the blocks on screen and a little either side, with the ones that have the Tab stop or the drag
  const shown = blocks.filter((b) => b.x + b.width >= view.left - HANDLE && b.x <= view.left + view.width + HANDLE)
  const kept = [activeIndex, held?.index ?? -1].filter((i) => i >= 0 && !shown.some((b) => b.cutIndex === i))
  const withHandles = [...shown, ...kept.map((i) => blocks[i])]
    .filter((b) => b.width >= MIN_HANDLES || b.cutIndex === activeIndex || b.cutIndex === held?.index)
    .sort((a, b) => a.cutIndex - b.cutIndex)

  useLayoutEffect(() => {
    if (!canvas.current) return
    draw(canvas.current, shown, cuts, scale, view.left, view.width, transcriptOf, (file) => !clips.includes(nameOf(file)))
  })

  if (!present) return null

  /** What the line under the strip reads: the edge being dragged or with the focus. */
  const readout = () => {
    const index = held ? held.index : focused ? activeIndex : -1
    if (index < 0) return ''
    const side = held ? drag!.side : tabStop.side
    const cut = cuts[index]
    const value = held ? held.now : edgeAt(cut, side, durations)
    return `Cut ${index + 1} ${side} ${value === undefined ? 'end' : formatTime(value)}`
  }

  return (
    <section className="timeline" aria-label="Timeline">
      <div className="timeline__bar">
        <p className="timeline__help" id="timeline-help">
          Drag an edge to trim. On an edge: arrows one frame, Page Up / Down next edge, Home / End first or last.
        </p>
        <span className="timeline__readout">{readout()}</span>
        <label className="timeline__zoom">
          Zoom
          <input type="range" min={0} max={1} step={0.01} value={zoom} onChange={(event) => setZoom(Number(event.target.value))} />
        </label>
      </div>
      <div ref={scroller} className="timeline__scroll"
        onScroll={(event) => {
          const left = event.currentTarget.scrollLeft
          setView((was) => ({ ...was, left }))
        }}>
        <div className="timeline__track" style={{ width: Math.max(total, held?.x ?? 0), height: HEIGHT }} onPointerDown={seek}>
          <canvas ref={canvas} className="timeline__canvas" style={{ width: view.width, height: HEIGHT }} aria-hidden="true" />
          {held && (
            <div className="timeline__change" style={{ left: Math.min(held.x, held.was), width: Math.abs(held.x - held.was) }} />
          )}
          <div ref={playhead} className="timeline__playhead" />
          {withHandles.flatMap((block) => (['start', 'end'] as const).map((side) => {
            const cut = cuts[block.cutIndex]
            const duration = durationOf(durations, cut.file)
            const moving = held?.index === block.cutIndex && drag!.side === side
            const value = moving ? held.now : edgeAt(cut, side, durations)
            const stop = cut.id === tabStop.id && side === tabStop.side
            const x = moving ? held.x : block.x + (side === 'start' ? 0 : block.width)
            const wide = Math.min(HANDLE, block.width / 2)
            return (
              <div
                key={`${cut.id}:${side}`}
                ref={(element) => {
                  if (cut.id !== tabStop.id || !element) return
                  handles.current.set(side, element)
                  return () => void handles.current.delete(side)
                }}
                role="slider"
                aria-label={`Cut ${block.cutIndex + 1} ${side}`}
                aria-describedby="timeline-help"
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={duration ?? value ?? 0}
                aria-valuenow={value ?? 0}
                aria-valuetext={value === undefined ? 'end' : formatTime(value)}
                aria-disabled={!canMove(cut, side)}
                tabIndex={stop ? 0 : -1}
                className={`timeline__edge timeline__edge--${side}${moving ? ' timeline__edge--drag' : ''}`}
                style={{ left: x, width: wide, pointerEvents: block.width < MIN_HANDLES ? 'none' : undefined }}
                onPointerDown={(event) => take(event, { id: cut.id, side }, cut)}
                onKeyDown={(event) => onEdgeKey(event, block.cutIndex, side)}
                onKeyUp={() => (repeating.current = '')}
                onFocus={() => {
                  setActive({ id: cut.id, side })
                  setFocused(true)
                }}
                onBlur={() => setFocused(false)}
              />
            )
          }))}
        </div>
      </div>
    </section>
  )
}
