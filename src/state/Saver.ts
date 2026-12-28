import { serializeCuts } from '../core/cutsFile'
import { messageOf } from '../core/messageOf'
import type { CutsDoc, Layer, ReelSettings } from '../core/types'
import { beforeSwitch } from '../hooks/beforeSwitch'
import { WriteConflictError, versionFiles } from '../store/ProjectStore'
import type { ProjectStore } from '../store/ProjectStore'
import type { ProjectAction, ProjectState } from './projectReducer'
import { TranscriptSync } from './transcriptSync'

/** A read that may find an invalid file: gives the value, or the reason it could not be read. Never throws. */
export async function attempt<T>(read: Promise<T | null>): Promise<{ value: T | null; error: string | null }> {
  try {
    return { value: await read, error: null }
  } catch (error) {
    return { value: null, error: messageOf(error) }
  }
}

/**
 * The writes of one file that is refused when someone else has changed it. They take turns, and a caller who has not
 * yet heard of an earlier one is not refused for it: the app's own writes are never taken for someone else's.
 */
class GuardedFile {
  private queue: Promise<unknown> = Promise.resolve()
  /** The versions our writes have replaced, and the one the last of them left. */
  private readonly replaced = new Set<number | null>()
  private newest: number | null = null
  /** What the write under way is writing: seeing it on disk before the write answers is no change. */
  writing: string | null = null

  /**
   * The file was found on disk with this time. One our last write did not leave is someone else's doing, and then no
   * earlier time of ours can be swapped for the newest: a copy moved back brings its old time with it.
   */
  found(modified: number | null): void {
    if (modified !== this.newest) this.replaced.clear()
  }

  write(text: string, expected: number | null, write: (expected: number | null) => Promise<number>): Promise<number> {
    const done = this.queue.then(async () => {
      const from = this.replaced.has(expected) ? this.newest : expected
      this.writing = text
      try {
        this.newest = await write(from)
      } finally {
        this.writing = null
      }
      this.replaced.add(expected).add(from)
      return this.newest
    })
    this.queue = done.catch(() => {})
    return done
  }
}

/**
 * Everything that writes one open version's edit: cuts.txt, layers.json, the options and the transcripts. The pause
 * after an edit and a switch of folder or version both come here, so there is one way each file is written. Each
 * save gives null, or a sentence saying why the file is not written.
 */
export class Saver {
  readonly transcripts: TranscriptSync
  private readonly store: ProjectStore
  private readonly report: (action: ProjectAction) => void
  private readonly delayMs: number
  private readonly cutsFile = new GuardedFile()
  private readonly layersFile = new GuardedFile()
  /** Options changed here and not known to be on disk; the timer of the pause, while it runs; and the last write. */
  private unsavedSettings: ReelSettings | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private settingsWrite: Promise<unknown> = Promise.resolve()

  /** `report` must ignore what arrives once the folder has been left. */
  constructor(store: ProjectStore, report: (action: ProjectAction) => void, delayMs: number) {
    this.store = store
    this.report = report
    this.delayMs = delayMs
    this.transcripts = new TranscriptSync(store, report, delayMs)
  }

  /** Whether options or corrections are not on disk. (Cuts and layers say so in the project's state.) */
  get unsaved(): boolean {
    return this.unsavedSettings !== null || this.transcripts.pending
  }

  /** Whether cuts.txt or layers.json holding `text` is our own write coming back. */
  isEcho(kind: 'cuts' | 'layers', text: string): boolean {
    return this.file(kind).writing === text
  }

  /** cuts.txt or layers.json was read from disk and is not our own write coming back. */
  found(kind: 'cuts' | 'layers', modified: number | null): void {
    this.file(kind).found(modified)
  }

  private file(kind: 'cuts' | 'layers'): GuardedFile {
    return kind === 'cuts' ? this.cutsFile : this.layersFile
  }

  async cuts(doc: CutsDoc, expected: number | null): Promise<string | null> {
    const file = versionFiles(this.store.short).cuts
    const text = serializeCuts(doc)
    try {
      // Passing the version we last saw makes the store refuse to overwrite a cuts.txt someone else changed since.
      const modified = await this.cutsFile.write(text, expected, (from) => this.store.writeCuts(text, from))
      this.report({ type: 'saved', doc, modified })
      return null
    } catch (error) {
      let why = messageOf(error)
      if (error instanceof WriteConflictError) {
        // A read that fails says nothing about what is in the file, so the edit on screen is not touched.
        try {
          const disk = await this.store.readCuts()
          this.found('cuts', disk?.modified ?? null)
          this.report({ type: 'externalCuts', text: disk?.text ?? '', modified: disk?.modified ?? null })
          return `${file} changed on disk: choose which version to keep first.`
        } catch (unread) {
          why = `it changed on disk and can't be read (${messageOf(unread)})`
        }
      }
      this.report({ type: 'saveFailed', what: 'cuts', message: why })
      return `${file} could not be saved (${why}).`
    }
  }

  async layers(layers: Layer[], expected: number | null): Promise<string | null> {
    try {
      const modified = await this.layersFile.write(JSON.stringify(layers), expected, (from) => this.store.writeLayers(layers, from))
      this.report({ type: 'layersSaved', layers, modified })
      return null
    } catch (error) {
      if (error instanceof WriteConflictError) {
        const { value, error: unread } = await attempt(this.store.readLayers())
        if (!unread) this.found('layers', value?.modified ?? null)
        this.report(unread ? { type: 'externalLayers', error: unread } : { type: 'externalLayers', read: value })
        return 'layers.json changed on disk: choose which titles to keep first.'
      }
      this.report({ type: 'saveFailed', what: 'layers', message: messageOf(error) })
      return `layers.json could not be saved (${messageOf(error)}).`
    }
  }

  /** Saves the options after a pause. */
  settingsSoon(settings: ReelSettings): void {
    this.stop()
    this.unsavedSettings = settings
    this.timer = setTimeout(() => void this.settings(), this.delayMs)
  }

  /** Writes the options still waiting, if any, and waits for any write under way. */
  async settings(): Promise<string | null> {
    this.stop()
    const settings = this.unsavedSettings
    if (!settings) {
      await this.settingsWrite
      return null
    }
    const write = this.settingsWrite.then(async () => {
      await this.store.writeSettings(settings)
      if (this.unsavedSettings === settings) this.unsavedSettings = null
    })
    this.settingsWrite = write.catch(() => {})
    try {
      await write
      return null
    } catch (error) {
      this.report({ type: 'saveFailed', what: 'settings', message: messageOf(error) })
      return `${versionFiles(this.store.short).settings} could not be saved (${messageOf(error)}).`
    }
  }

  /** The options file changed on disk: it wins over a change still waiting for the pause, and we say so. */
  settingsReplaced(): void {
    this.unsavedSettings = null
    if (this.timer === undefined) return
    this.stop()
    const file = versionFiles(this.store.short).settings
    this.report({ type: 'saveFailed', what: 'settings', message: `${file} changed on disk, so your last change was not saved` })
  }

  /** Runs other work on settings files in turn with the writes of this one. */
  afterSettings(work: () => Promise<void>): void {
    this.settingsWrite = this.settingsWrite.then(work).catch(console.error)
  }

  /** No more pause: what waits for one is written only if asked for. */
  stop(): void {
    clearTimeout(this.timer)
    this.timer = undefined
  }

  /** Writes all of `now` that is not on disk, and what boxes such as the plan still hold. Gives what is not written. */
  async all(now: ProjectState): Promise<string[]> {
    const problems: (string | null)[] = []
    if (now.conflict) problems.push(`${versionFiles(this.store.short).cuts} changed on disk: choose which version to keep first.`)
    else if (now.dirty && !now.readOnly) problems.push(await this.cuts(now.doc, now.lastModified))
    if (now.layersConflict) problems.push('layers.json changed on disk: choose which titles to keep first.')
    else if (now.layersDirty && now.layersError) problems.push(`Your titles can't be written: ${now.layersError}`)
    else if (now.layersDirty) problems.push(await this.layers(now.layers, now.layersModified))
    problems.push(await this.settings())
    const left = await this.transcripts.flush()
    if (left.length > 0) problems.push(`Your corrections to ${left.map((clip) => `transcripts/${clip}.json`).join(', ')} could not be saved.`)
    const boxes = await Promise.all([...beforeSwitch].map((save) => save()))
    if (!boxes.every(Boolean)) problems.push('plan.txt could not be saved.')
    return problems.filter((problem) => problem !== null)
  }
}
