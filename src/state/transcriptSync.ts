import type { Transcript } from '../core/types'
import { WriteConflictError } from '../store/ProjectStore'
import type { ProjectStore } from '../store/ProjectStore'
import type { ProjectAction } from './projectReducer'

/**
 * Keeps one folder's transcripts and the files in step. Reads and writes take turns, so neither sees the other half
 * done. A file someone else changed wins over a correction not yet written, and the person is told, as with settings.
 */
export class TranscriptSync {
  private readonly store: ProjectStore
  private readonly report: (action: ProjectAction) => void
  private readonly delayMs: number
  /** What each file held when last read or written. */
  private readonly disk = new Map<string, Transcript>()
  /** Corrections not on disk: waiting for the pause, being written, or failed. */
  private readonly unsaved = new Map<string, Transcript>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private queue = Promise.resolve()

  constructor(store: ProjectStore, report: (action: ProjectAction) => void, delayMs: number) {
    this.store = store
    this.report = report
    this.delayMs = delayMs
  }

  /** Reads the transcripts of these clips and reports the ones that differ from last time. */
  load(clips: string[]): void {
    this.takeTurn(() => this.read(clips))
  }

  /** Writes a correction after a pause in that clip's corrections. */
  save(transcript: Transcript): void {
    const { clip } = transcript
    this.unsaved.set(clip, transcript)
    clearTimeout(this.timers.get(clip))
    this.timers.set(clip, setTimeout(() => this.takeTurn(() => this.write(clip)), this.delayMs))
  }

  private takeTurn(work: () => Promise<void>): void {
    this.queue = this.queue.then(work).catch(console.error)
  }

  private async read(clips: string[]): Promise<void> {
    const found = await this.store.readTranscripts(clips)
    const changes: Record<string, Transcript | null> = {}
    const lost: string[] = []
    for (const clip of clips) {
      const now = found[clip]
      if (now === this.disk.get(clip)) continue // the store gives the same object while the file is unchanged
      changes[clip] = now ?? null
      if (now) this.disk.set(clip, now)
      else this.disk.delete(clip)
      if (this.unsaved.delete(clip)) {
        clearTimeout(this.timers.get(clip))
        lost.push(clip)
      }
    }
    if (Object.keys(changes).length === 0) return
    this.report({ type: 'refreshed', transcripts: changes })
    for (const clip of lost) {
      const message = `transcripts/${clip}.json changed on disk, so your last correction was not saved`
      this.report({ type: 'saveFailed', what: 'transcript', message })
    }
  }

  private async write(clip: string): Promise<void> {
    const transcript = this.unsaved.get(clip)
    if (!transcript) return // the file changed on disk during the pause
    try {
      await this.store.writeTranscript(transcript, this.disk.get(clip))
    } catch (error) {
      if (error instanceof WriteConflictError) return this.read([clip])
      const message = error instanceof Error || error instanceof DOMException ? error.message : String(error)
      this.report({ type: 'saveFailed', what: 'transcript', message })
      return
    }
    this.disk.set(clip, transcript)
    if (this.unsaved.get(clip) === transcript) this.unsaved.delete(clip)
  }
}
