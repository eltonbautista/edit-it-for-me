import { useEffect, useLayoutEffect, useState } from 'react'
import type { Take } from '../core/cleanup'
import { durationOf, nameOf } from '../core/clipName'
import { cutSeconds, editTime, locate } from '../core/playback'
import type { Cut } from '../core/types'
import { useProject } from '../state/useProject'
import type { ProjectStore } from '../store/ProjectStore'

/**
 * How close to a cut's end counts as there. Chrome puts a frame on screen a refresh before currentTime gets to it, so
 * anything much under a frame at 30 fps shows the first removed one.
 */
const LEAD = 0.04
/** How much is played before and after a stretch being checked. */
const AROUND = 1

interface Project {
  cuts: Cut[]
  durations: Record<string, number>
  unplayable: string[]
  clips: string[]
  store: ProjectStore | null
  found(file: string, duration: number): void
  failed(file: string): void
}

/** Where the player is: a source time in one cut. */
interface Place {
  index: number
  id: string
  file: string
  time: number
}

const placeAt = (cuts: Cut[], index: number, time = cuts[index].start): Place => ({ index, id: cuts[index].id, file: nameOf(cuts[index].file), time })

/**
 * Plays a cut list on one <video>. It works on the element directly and lives outside React's rendering: only
 * "playing" and the files it skips are React state.
 */
class CutPlayer {
  private readonly setPlaying: (playing: boolean) => void
  private readonly setSkipped: (files: string[]) => void
  private project: Project | null = null
  private video: HTMLVideoElement | null = null
  private place: Place | null = null
  private playing = false
  private finished = false
  /** Where playing stops by itself: a source time in one cut. */
  private until: { index: number; time: number } | null = null
  /** The clip in the video element; null while there is none. */
  private loaded: string | null = null
  /** Counts what was asked of the video, so a clip that arrives late is dropped. */
  private turn = 0
  private frameRequest = 0
  private nearEnd: ReturnType<typeof setTimeout> | undefined
  /** The URL made for each clip, and when the file it was made from had last changed. */
  private readonly urls = new Map<string, { url: Promise<string | null>; modified: Promise<number | null> }>()
  private readonly missing = new Set<string>()
  /** Clips that have loaded from the URL kept for them: one that fails after that may only have been replaced. */
  private readonly played = new Set<string>()
  /** The version of each clip that has been asked for a second time: a damaged file loads and fails for ever. */
  private readonly retried = new Map<string, number | null>()
  private readonly listeners = new Set<(at: number) => void>()

  constructor(setPlaying: (playing: boolean) => void, setSkipped: (files: string[]) => void) {
    this.setPlaying = setPlaying
    this.setSkipped = setSkipped
  }

  update(project: Project) {
    const before = this.project
    this.project = project
    // a clip that was added may be one that was missing
    if (before && before.clips !== project.clips && this.missing.size > 0) {
      this.missing.clear()
      this.setSkipped([])
    }
    if (before && before.cuts !== project.cuts) this.follow()
    else this.emit()
  }

  attach(video: HTMLVideoElement) {
    this.video = video
    const on = {
      loadedmetadata: () => this.measured(),
      timeupdate: () => this.check(), // keeps going where frames are not shown: a hidden tab, sound without picture
      seeked: () => this.check(),
      // queued with timeupdate and pause at a clip's end: by now check() may have seeked away, or changed the clip
      ended: () => this.playing && video.ended && this.loaded !== null && this.next(),
      pause: () => this.playing && video.paused && !video.ended && this.loaded !== null && this.stop(), // e.g. a media key
      error: () => this.broken(),
    }
    for (const [type, listener] of Object.entries(on)) video.addEventListener(type, listener)
    const onFrame = () => {
      this.check()
      this.frameRequest = video.requestVideoFrameCallback(onFrame)
    }
    this.frameRequest = video.requestVideoFrameCallback?.(onFrame) ?? 0 // jsdom has none
    const cuts = this.project?.cuts ?? []
    if (!this.place && cuts.length > 0) this.place = placeAt(cuts, 0)
    this.show()

    return () => {
      for (const [type, listener] of Object.entries(on)) video.removeEventListener(type, listener)
      video.cancelVideoFrameCallback?.(this.frameRequest)
      this.stop()
      this.unload()
      this.video = null
    }
  }

  dispose() {
    for (const { url } of this.urls.values()) void url.then((made) => made && URL.revokeObjectURL(made), () => {})
    this.urls.clear()
  }

  readonly toggle = () => {
    const cuts = this.project?.cuts ?? []
    if (this.playing) return this.stop()
    if (!this.video || cuts.length === 0) return
    if (!this.place || this.finished) this.place = placeAt(cuts, 0)
    this.finished = false
    this.start()
  }

  /** Plays from about a second before a stretch of one cut to about a second after it, so it is heard in context. */
  readonly playAround = (index: number, from: number, to: number) => {
    const cuts = this.project?.cuts ?? []
    const cut = cuts[index]
    if (!cut) return
    const endOf = (each: Cut) => {
      const seconds = cutSeconds(each, this.project!.durations)
      return seconds === undefined ? undefined : each.start + seconds
    }
    const previous = cuts[index - 1]
    const lead = Math.max(0, AROUND - (from - cut.start)) // what this cut has not got ahead of the stretch
    const previousEnd = previous && endOf(previous)
    this.stop()
    this.place = lead > 0 && previousEnd !== undefined
      ? placeAt(cuts, index - 1, Math.max(previous.start, previousEnd - lead))
      : placeAt(cuts, index, Math.max(cut.start, from - AROUND))
    const end = endOf(cut) ?? Infinity
    const after = Math.min(to, end) + AROUND
    const next = cuts[index + 1]
    this.until = after <= end && after < Infinity
      ? { index, time: after }
      : next ? { index: index + 1, time: next.start + (end < Infinity ? after - end : AROUND) } : null
    this.finished = false
    this.start()
  }

  /** Plays one take and nothing either side of it, through any cuts it is split into. */
  readonly playTake = ({ cutIndex, from, lastCutIndex, to }: Take) => {
    const cuts = this.project?.cuts ?? []
    if (!cuts[cutIndex] || !cuts[lastCutIndex]) return
    this.stop()
    this.place = placeAt(cuts, cutIndex, from)
    this.until = { index: lastCutIndex, time: to }
    this.finished = false
    this.start()
  }

  private start() {
    this.playing = true
    this.setPlaying(true)
    this.show()
  }

  readonly seek = (at: number) => {
    if (!this.project) return
    const { cuts, durations } = this.project
    const spot = locate(cuts, durations, at)
    if (!spot) return
    this.finished = false
    this.until = null
    this.place = placeAt(cuts, spot.cutIndex, spot.time)
    this.show()
  }

  readonly onTick = (listener: (at: number) => void) => {
    this.listeners.add(listener)
    listener(this.at())
    return () => void this.listeners.delete(listener)
  }

  private at() {
    if (!this.project || !this.place) return 0
    return editTime(this.project.cuts, this.project.durations, this.place.index, this.place.time)
  }

  private emit() {
    const at = this.at()
    for (const listener of this.listeners) listener(at)
  }

  private stop() {
    this.playing = false
    this.until = null
    this.setPlaying(false)
    clearTimeout(this.nearEnd)
    this.video?.pause()
  }

  private unload() {
    this.turn++
    this.loaded = null
    this.video?.removeAttribute('src')
    this.video?.load()
  }

  private resume() {
    if (!this.playing) return
    this.video?.play()?.catch((error: unknown) => {
      // AbortError: the source changed before play could start, and the new one is already asked to play
      if (!(error instanceof DOMException && error.name === 'AbortError')) this.stop()
    })
  }

  private cannotPlay(file: string) {
    return this.missing.has(file) || (this.project?.unplayable.includes(file) ?? false)
  }

  /** Puts the current place on screen, and carries on playing if it was. */
  private show() {
    const { video, place, project } = this
    if (!video || !place || !project?.store) return
    const turn = ++this.turn
    if (this.cannotPlay(place.file)) return this.skip()
    if (this.loaded === place.file) {
      if (place.time >= video.duration - LEAD) return this.next() // play() at the very end would start the clip over
      video.currentTime = place.time
      this.resume()
      return this.emit()
    }
    this.loaded = null
    video.pause()
    this.emit()
    let kept = this.urls.get(place.file)
    if (!kept) {
      // asked first: a file changed between the two then counts as a new version, and is asked for again
      const modified = project.store.getClipModified(place.file).catch(() => null)
      kept = { modified, url: project.store.getClipUrl(place.file) }
      this.urls.set(place.file, kept)
    }
    kept.url.catch(() => null).then((source) => {
      if (turn !== this.turn || !this.place) return
      if (!source) {
        this.urls.delete(place.file)
        this.missing.add(place.file)
        return this.skip()
      }
      video.src = source
      video.currentTime = this.place.time // before the video has loaded, this is where it will start
      this.loaded = place.file
      this.resume()
    })
  }

  /** Names every clip of the edit that can't be played. */
  private report() {
    const files = (this.project?.cuts ?? []).map((cut) => cut.file)
    this.setSkipped([...new Set(files.filter((file) => this.cannotPlay(nameOf(file))))])
  }

  /** The current cut's clip can't be played: say so and go past it. */
  private skip() {
    this.report()
    this.next()
  }

  private next() {
    const cuts = this.project?.cuts ?? []
    const from = this.place
    if (!from) return
    // the stretch to play ran to the end of its cut
    if (this.until && from.index >= this.until.index && from.index + 1 < cuts.length) return this.stop()
    // a loop, not a skip for each: there can be thousands of cuts of a missing clip
    let index = from.index + 1
    while (index < cuts.length && this.cannotPlay(nameOf(cuts[index].file))) index++
    if (index > from.index + 1) this.report()
    if (index >= cuts.length) {
      this.finished = true
      return this.stop()
    }
    const cut = cuts[index]
    this.place = placeAt(cuts, index)
    // where one cut carries straight on into the next, the video is already there
    const carriesOn = this.playing && this.loaded === this.place.file && cuts[index - 1].end === cut.start && !this.video?.ended
    if (carriesOn) this.emit()
    else this.show()
  }

  /** While playing: note where the video is, and move on at the end of the cut. */
  private check() {
    const { video, place, project } = this
    if (!video || !place || !project || this.loaded !== place.file || video.seeking) return
    if (!this.playing) return this.emit()
    const left = Math.min(project.cuts[place.index]?.end ?? Infinity, video.duration || Infinity) - LEAD - video.currentTime
    clearTimeout(this.nearEnd)
    if (left <= 0) return this.next()
    place.time = video.currentTime // only ever a time inside the cut
    const { until } = this
    if (until && (place.index > until.index || (place.index === until.index && place.time >= until.time))) return this.stop()
    // frames come too far apart to stop at the right one: the last stretch is timed
    if (left < 0.1) this.nearEnd = setTimeout(() => this.check(), left * 1000)
    this.emit()
  }

  private measured() {
    const { video, loaded, project } = this
    if (!video || !loaded || !project) return
    this.played.add(loaded)
    if (Number.isFinite(video.duration) && durationOf(project.durations, loaded) === undefined) project.found(loaded, video.duration)
    if (this.place && this.place.time >= video.duration - LEAD) this.next() // the cut starts past the clip's end
  }

  private broken() {
    const file = this.loaded
    if (!file) return
    const kept = this.urls.get(file)
    void kept?.url.then((url) => url && URL.revokeObjectURL(url), () => {})
    this.urls.delete(file)
    this.loaded = null
    // the URL of a file that has been replaced on disk no longer reads: ask for it again, once for each version
    if (!kept || !this.played.delete(file)) return this.giveUp(file)
    const turn = this.turn
    void kept.modified.then((modified) => {
      const again = this.retried.get(file) !== modified
      this.retried.set(file, modified)
      if (turn !== this.turn) return // something else has been asked of the video meanwhile
      if (again) this.show()
      else this.giveUp(file)
    })
  }

  private giveUp(file: string) {
    this.project?.failed(file)
    this.missing.add(file)
    this.skip()
  }

  /** The cuts changed: find the footage that was on screen again, or stop next to where it was. */
  private follow() {
    const cuts = this.project!.cuts
    const was = this.place
    if (this.until) this.stop() // it names a cut by its place in the old list
    if (cuts.length === 0) {
      this.place = null
      this.stop()
      this.unload()
      return this.emit()
    }
    if (!was) {
      this.place = placeAt(cuts, 0)
      return this.show()
    }
    const holding = cuts
      .map((cut, index) => ({ cut, index }))
      .filter(({ cut }) => nameOf(cut.file) === was.file && was.time >= cut.start - 0.001 && was.time < (cut.end ?? Infinity))
    // the same cut if it still holds it, else the copy nearest to where it was (the same footage can be there twice)
    const distance = ({ cut, index }: (typeof holding)[number]) => (cut.id === was.id ? -1 : Math.abs(index - was.index))
    const found = holding.sort((a, b) => distance(a) - distance(b))[0]
    if (found) {
      this.place = placeAt(cuts, found.index, was.time)
      return this.emit()
    }
    this.stop()
    this.place = placeAt(cuts, Math.min(was.index, cuts.length - 1))
    this.show()
  }
}

/**
 * The player of the edit. Put videoRef on a <video>. Like a Vue composable that wraps a plain class: React only
 * hears about playing/paused, so nothing re-renders while it plays; follow the position with onTick.
 */
export function useCutPlayer(cuts: Cut[]) {
  const { state, dispatch, store } = useProject()
  const [playing, setPlaying] = useState(false)
  const [skipped, setSkipped] = useState<string[]>([])
  // A ref that is also state: the effect below runs again when the <video> appears or goes.
  const [video, videoRef] = useState<HTMLVideoElement | null>(null)
  const [player] = useState(() => new CutPlayer(setPlaying, setSkipped))
  const { durations, unplayable, clips } = state

  useLayoutEffect(() => {
    player.update({
      cuts, durations, unplayable, clips, store,
      found: (file, duration) => dispatch({ type: 'durationFound', file, duration }),
      failed: (file) => dispatch({ type: 'previewFailed', file }),
    })
  }, [player, cuts, durations, unplayable, clips, store, dispatch])
  useEffect(() => (video ? player.attach(video) : undefined), [player, video])
  useEffect(() => () => player.dispose(), [player])

  return { videoRef, playing, skipped, toggle: player.toggle, seek: player.seek, playAround: player.playAround, playTake: player.playTake, onTick: player.onTick }
}

export type CutPlayerApi = ReturnType<typeof useCutPlayer>
