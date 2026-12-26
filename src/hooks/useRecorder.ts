import { useEffect, useLayoutEffect, useState } from 'react'
import type { ProjectStore, Recording } from '../store/ProjectStore'
import { holdsUnsaved, switchBlockers } from './beforeSwitch'

export type Source = 'camera' | 'screen' | 'both'

/** The file names of what was saved. */
export interface Saved {
  camera?: string
  screen?: string
}

interface RecorderState {
  /** ready: the camera is on and shown, nothing is being recorded yet. */
  phase: 'idle' | 'ready' | 'starting' | 'recording' | 'saving'
  /** What to show: the camera, or the screen when that is all there is. */
  preview: MediaStream | null
  problem: string | null
}

const IDLE: RecorderState = { phase: 'idle', preview: null, problem: null }

/** In order of liking. The first is what every program opens. */
const TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm']

// no larger than 1080p: the MP4 the browser makes (level 4.0) goes no further
const CAMERA: MediaStreamConstraints = { video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } }, audio: true }
const SCREEN: DisplayMediaStreamOptions = { video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 30 } }, audio: false }
const QUALITY = {
  videoBitsPerSecond: 8_000_000,
  audioBitsPerSecond: 192_000,
  // MP4 reaches the file only a whole stretch between keyframes at a time
  videoKeyFrameIntervalDuration: 2000,
}

const messageOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error)

/** Why the browser would not give a camera, microphone or screen, in words. */
function refusal(error: unknown, what: string): string {
  const name = typeof error === 'object' && error !== null && 'name' in error ? error.name : ''
  if (name === 'NotAllowedError') {
    if (what === 'screen') return 'No screen was shared, so nothing was recorded.'
    return `Access to the ${what} was not allowed. Allow it for this page (the icon in the address bar) and in your computer's privacy settings, then try again.`
  }
  if (name === 'NotFoundError') return `Found no ${what} to record with.`
  if (name === 'NotReadableError') return `The ${what} could not be started: another program may be using it.`
  return `The ${what} could not be started: ${messageOf(error)}`
}

const release = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop())

/** "2026-12-22 14.03", by the clock here. */
function stamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`
}

/** One file being recorded. */
interface Tape {
  role: keyof Saved
  file: Recording
  recorder: MediaRecorder
  /** The writes so far, one after another. */
  writes: Promise<void>
  stopped: Promise<void>
  written: number
  /** A write failed: nothing after it is written, so that the file has no hole in it. */
  broken: boolean
}

/**
 * Records the camera, the screen or both into the project folder. Like the player, a plain class outside React: the
 * component only hears what to show.
 */
class Recorder {
  private readonly show: (state: RecorderState) => void
  private store: ProjectStore | null = null
  private saved: (saved: Saved, failed: boolean) => void = () => {}
  private state = IDLE
  /** The camera and microphone, held from when they are shown until recording ends. */
  private camera: MediaStream | null = null
  /** Every stream being held. */
  private readonly streams = new Set<MediaStream>()
  private tapes: Tape[] = []
  /** Counts what was asked for, so that a stream arriving after it stopped being wanted is let go. */
  private turn = 0
  private failed = false

  constructor(show: (state: RecorderState) => void) {
    this.show = show
  }

  update(store: ProjectStore | null, saved: (saved: Saved, failed: boolean) => void) {
    this.store = store
    this.saved = saved
  }

  private set(patch: Partial<RecorderState>) {
    this.state = { ...this.state, ...patch }
    const { phase } = this.state
    const busy = phase === 'starting' || phase === 'recording' || phase === 'saving'
    if (busy) switchBlockers.add(this)
    else switchBlockers.delete(this)
    this.show(this.state)
  }

  private get busy() {
    return this.state.phase === 'starting' || this.state.phase === 'recording' || this.state.phase === 'saving'
  }

  private letGo() {
    for (const stream of this.streams) release(stream)
    this.streams.clear()
    this.camera = null
  }

  /** The stream, if it is still wanted by the time it arrives. */
  private async hold(asked: Promise<MediaStream>, turn: number, what: string): Promise<MediaStream | null> {
    try {
      const stream = await asked
      if (turn !== this.turn) {
        release(stream)
        return null
      }
      this.streams.add(stream)
      return stream
    } catch (error) {
      if (turn === this.turn) {
        this.letGo()
        this.set({ ...IDLE, problem: refusal(error, what) })
      }
      return null
    }
  }

  /** Turns the camera on for a look before recording; the screen is only asked for when recording starts. */
  readonly prepare = async (source: Source) => {
    if (this.busy) return
    const turn = ++this.turn
    this.letGo()
    this.set(IDLE)
    if (source === 'screen') return
    const camera = await this.hold(navigator.mediaDevices.getUserMedia(CAMERA), turn, 'camera and microphone')
    this.camera = camera
    if (!camera) return
    this.set({ phase: 'ready', preview: camera })
    // pulled out while only looked at; once recording, start() sees to it
    for (const track of camera.getTracks()) {
      track.addEventListener('ended', () => {
        if (this.camera !== camera || this.state.phase !== 'ready') return
        this.letGo()
        this.set({ ...IDLE, problem: 'The camera or microphone was disconnected.' })
      })
    }
  }

  readonly start = async ({ source }: { source: Source }) => {
    const store = this.store
    if (this.busy || !store) return
    const turn = ++this.turn
    this.failed = false
    this.set({ phase: 'starting', problem: null })
    if (source === 'screen') this.letGo()
    let screen: MediaStream | null = null
    if (source !== 'camera') {
      // first: the browser only lets a screen be asked for straight from a click
      screen = await this.hold(navigator.mediaDevices.getDisplayMedia(SCREEN), turn, 'screen')
      if (!screen) return
    }
    let camera = this.camera
    if (source !== 'screen' && !camera) {
      camera = await this.hold(navigator.mediaDevices.getUserMedia(CAMERA), turn, 'camera and microphone')
      if (!camera) return
      this.camera = camera
    }
    const sound = camera ?? (await this.hold(navigator.mediaDevices.getUserMedia({ audio: true }), turn, 'microphone'))
    if (!sound) return

    const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? TYPES[TYPES.length - 1]
    const ext = mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'
    const when = stamp(new Date())
    // the screen first: of the two it is the main camera
    const wanted: [keyof Saved, MediaStream][] = []
    if (screen) wanted.push(['screen', screen])
    if (camera) wanted.push(['camera', camera])
    const tapes: Tape[] = []
    try {
      for (const [role, picture] of wanted) {
        const file = await store.createRecording(`${role} ${when}.${ext}`)
        try {
          const stream = new MediaStream([picture.getVideoTracks()[0], sound.getAudioTracks()[0]])
          tapes.push(this.tape(role, file, new MediaRecorder(stream, { mimeType, ...QUALITY })))
        } catch (error) {
          await file.abort().catch(() => {})
          throw error
        }
      }
      if (turn !== this.turn) return void (await this.discard(tapes))
      for (const { recorder } of tapes) recorder.start(1000)
    } catch (error) {
      await this.discard(tapes)
      if (turn !== this.turn) return
      this.letGo()
      this.set({ ...IDLE, problem: `The recording could not be started: ${messageOf(error)}` })
      return
    }
    this.tapes = tapes
    this.set({ phase: 'recording', preview: camera ?? screen })
    // "Stop sharing", or a camera or microphone pulled out: a normal end
    const tracks = [...this.streams].flatMap((stream) => stream.getTracks())
    for (const track of tracks) track.addEventListener('ended', () => void this.stop())
    if (tracks.some((track) => track.readyState === 'ended')) void this.stop()
  }

  private tape(role: keyof Saved, file: Recording, recorder: MediaRecorder): Tape {
    const tape: Tape = { role, file, recorder, writes: Promise.resolve(), stopped: Promise.resolve(), written: 0, broken: false }
    tape.stopped = new Promise((resolve) => {
      recorder.onstop = () => resolve()
    })
    recorder.ondataavailable = ({ data }) => {
      tape.writes = tape.writes.then(async () => {
        if (tape.broken || data.size === 0) return
        try {
          await file.write(data)
          tape.written += data.size
        } catch (error) {
          tape.broken = true
          this.fail(`${file.name} could not be written (${messageOf(error)}), so the recording was stopped.`)
        }
      })
    }
    recorder.onerror = (event) => {
      const { error } = event as Event & { error?: unknown }
      this.fail(`Recording the ${role} failed (${messageOf(error ?? 'no reason given')}), so the recording was stopped.`)
    }
    return tape
  }

  private fail(problem: string) {
    this.failed = true
    this.set({ problem: this.state.problem ?? problem })
    void this.stop()
  }

  private async discard(tapes: Tape[]) {
    for (const { file } of tapes) await file.abort().catch(() => {})
  }

  readonly stop = async () => {
    if (this.state.phase === 'starting') {
      this.turn++
      this.letGo()
      return this.set(IDLE)
    }
    if (this.state.phase !== 'recording') return
    this.set({ phase: 'saving', preview: null })
    const tapes = this.tapes
    for (const { recorder } of tapes) if (recorder.state !== 'inactive') recorder.stop()
    this.letGo() // the camera light goes out now; what is left of the recording is already on its way
    const saved: Saved = {}
    const lost: string[] = []
    for (const tape of tapes) {
      await tape.stopped
      await tape.writes
      if (tape.written > 0) {
        try {
          await tape.file.close()
          saved[tape.role] = tape.file.name
          continue
        } catch (error) {
          this.failed = true
          lost.push(`${tape.file.name} could not be saved (${messageOf(error)}).`)
        }
      }
      await tape.file.abort().catch(() => {})
    }
    this.tapes = []
    const some = Object.keys(saved).length > 0
    const nothing = !some && !this.failed ? 'Nothing was recorded.' : ''
    const problem = [this.state.problem, ...lost, nothing].filter(Boolean).join(' ') || null
    this.set({ ...IDLE, problem })
    if (some) this.saved(saved, this.failed)
  }

  /** Lets the camera go: a recording under way is stopped and saved first. */
  readonly release = () => {
    if (this.state.phase === 'recording') return void this.stop()
    if (this.state.phase === 'saving') return
    this.turn++
    this.letGo()
    this.set(IDLE)
  }
}

/**
 * Recording into `store`'s folder; `onSaved` is told what was kept, and whether something went wrong on the way. Like
 * a Vue composable around a plain class, as useCutPlayer is.
 */
export function useRecorder(store: ProjectStore | null, onSaved: (saved: Saved, failed: boolean) => void) {
  const [state, setState] = useState(IDLE)
  const [recorder] = useState(() => new Recorder(setState))
  useLayoutEffect(() => recorder.update(store, onSaved))
  useEffect(() => recorder.release, [recorder]) // like onUnmounted

  const busy = state.phase === 'starting' || state.phase === 'recording' || state.phase === 'saving'
  useEffect(() => (busy ? holdsUnsaved(() => true) : undefined), [busy])

  return { state, prepare: recorder.prepare, start: recorder.start, stop: recorder.stop, release: recorder.release }
}
