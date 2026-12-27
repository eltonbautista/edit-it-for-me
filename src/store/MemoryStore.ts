import { clipName } from '../core/clipName'
import { SHORTS_FOLDER, shortNameProblem, shortNames } from '../core/shorts'
import type { Layer, ReelSettings, RenderStatus, Summary, Transcript } from '../core/types'
import { parseLayers, parseStatus, parseStyle, parseSummary } from './parse'
import { WATCHED_FILES, isClipName, isMediaName, versionFiles } from './ProjectStore'
import { WriteConflictError } from './ProjectStore'
import type { ChangeKind, FileRead, LayersRead, ProjectStore, Recording, StyleReading } from './ProjectStore'
import { writeShort } from './newShort'
import { SettingsFile } from './SettingsFile'
import { TranscriptFiles } from './TranscriptFiles'
import { freeName } from './freeName'

interface Watcher {
  files: Record<ChangeKind, string>
  onChange: (kind: ChangeKind) => void
  /** The `modified` each watched file had when this watcher last looked (null = file missing). */
  seen: Map<string, number | null>
}

/**
 * A project folder held in memory. Used by tests and for developing the UI without a real folder.
 * `externalWrite` plays the part of Claude editing a file; `tick` runs one watch poll.
 */
export class MemoryStore implements ProjectStore {
  readonly name: string
  readonly short: string | null = null
  /** The folder itself: the stores of its shorts (forShort) share it. */
  private disk = {
    files: new Map<string, { text: string; modified: number }>(),
    watchers: new Set<Watcher>(),
    clock: 1000,
  }
  private layersRest: Record<string, unknown> = {}
  private readonly settingsFile = new SettingsFile()
  private readonly transcripts = new TranscriptFiles({
    open: async (path) => {
      const entry = this.disk.files.get(path)
      return entry ? { modified: entry.modified, text: async () => entry.text } : null
    },
    write: async (path, text) => this.put(path, text),
  })

  constructor(init: { name: string; files: Record<string, string> }) {
    this.name = init.name
    for (const [file, text] of Object.entries(init.files)) this.put(file, text)
  }

  async listShorts(): Promise<string[]> {
    return shortNames(this.shortFiles())
  }

  forShort(name: string): MemoryStore {
    const problem = shortNameProblem(name)
    if (problem) throw new Error(problem)
    const other = new MemoryStore({ name: this.name, files: {} })
    other.disk = this.disk
    return Object.assign(other, { short: name })
  }

  async createShort(name: string, cuts: string, settings: ReelSettings): Promise<void> {
    await writeShort(
      {
        list: async () => this.shortFiles(),
        write: async (path, text) => this.put(path, text),
        remove: async (path) => this.externalDelete(path),
      },
      name, cuts, settings,
    )
  }

  private shortFiles(): string[] {
    const under = `${SHORTS_FOLDER}/`
    return [...this.disk.files.keys()].filter((file) => file.startsWith(under)).map((file) => file.slice(under.length))
  }

  private get files(): Record<ChangeKind, string> {
    return { ...WATCHED_FILES, ...versionFiles(this.short) }
  }

  /**
   * Someone other than the store changes a file. The next `tick` reports it. `modified`: the file brings its own time
   * with it, as a copy that is moved back does.
   */
  externalWrite(file: string, text: string, modified?: number): void {
    this.put(file, text)
    if (modified !== undefined) this.disk.files.set(file, { text, modified })
  }

  /** Someone other than the store deletes a file. */
  externalDelete(file: string): void {
    this.disk.files.delete(file)
  }

  /** One poll of every watcher, synchronously (a real store would poll on a timer). */
  tick(): void {
    for (const watcher of this.disk.watchers) {
      for (const kind of Object.keys(watcher.files) as ChangeKind[]) {
        const file = watcher.files[kind]
        const current = this.modifiedOf(file)
        if (current !== watcher.seen.get(file)) {
          watcher.seen.set(file, current)
          watcher.onChange(kind)
        }
      }
    }
  }

  async readCuts(): Promise<FileRead | null> {
    return this.read(this.files.cuts)
  }

  async writeCuts(text: string, expectedModified?: number | null): Promise<number> {
    this.expect(this.files.cuts, expectedModified)
    return this.writeOwn(this.files.cuts, text)
  }

  async readLayers(): Promise<LayersRead | null> {
    const file = this.read('layers.json')
    if (!file) return null
    const { layers, rest } = parseLayers(file.text)
    this.layersRest = rest
    return { layers, modified: file.modified }
  }

  async writeLayers(layers: Layer[], expectedModified?: number | null): Promise<number> {
    const text = JSON.stringify({ ...this.layersRest, version: 1, layers }, null, 2) + '\n'
    parseLayers(text)
    this.expect('layers.json', expectedModified)
    return this.writeOwn('layers.json', text)
  }

  private expect(file: string, modified: number | null | undefined): void {
    if (modified === undefined) return
    const current = this.modifiedOf(file)
    if (current !== null && current !== modified) throw new WriteConflictError(file)
  }

  async readSummary(): Promise<Summary | null> {
    const file = this.read('summary.json')
    return file ? parseSummary(file.text) : null
  }

  async readSettings(): Promise<ReelSettings | null> {
    return this.settingsFile.read(this.read(this.files.settings)?.text ?? null)
  }

  async writeSettings(settings: ReelSettings): Promise<void> {
    const file = this.files.settings
    const { text, all } = this.settingsFile.merge(this.read(file)?.text ?? null, settings)
    if (all) this.writeOwn(file, text)
    else this.put(file, text)
    this.settingsFile.wrote(settings)
  }

  async readStatus(): Promise<RenderStatus | null> {
    const file = this.read('status.json')
    return file ? parseStatus(file.text) : null
  }

  async readTranscripts(clips: string[], unreadable?: (clip: string) => void): Promise<Record<string, Transcript>> {
    return this.transcripts.read(clips, unreadable)
  }

  async writeTranscript(transcript: Transcript, replaces?: Transcript): Promise<void> {
    await this.transcripts.write(transcript, replaces)
  }

  async readPlan(): Promise<FileRead | null> {
    return this.read('plan.txt')
  }

  async writePlan(text: string): Promise<number> {
    return this.writeOwn('plan.txt', text)
  }

  async readStyle(): Promise<StyleReading | null> {
    const file = this.disk.files.get('style.json')
    if (!file) return null
    const sheet = this.disk.files.get('style-sheet.jpg')
    return { profile: parseStyle(file.text), modified: file.modified, sheetUrl: sheet ? URL.createObjectURL(new Blob([sheet.text])) : null }
  }

  async createRecording(wanted: string): Promise<Recording> {
    const name = await freeName(wanted, (each) => this.disk.files.has(each))
    this.put(name, '')
    let written = ''
    return {
      name,
      write: async (chunk) => {
        written += await chunk.text()
      },
      close: async () => {
        this.put(name, written)
      },
      abort: async () => {
        this.disk.files.delete(name)
      },
    }
  }

  async listClips(named: string[] = []): Promise<string[]> {
    return this.list(isClipName, named)
  }

  async listMedia(named: string[] = []): Promise<string[]> {
    return this.list(isMediaName, named)
  }

  private list(wanted: (name: string) => boolean, named: string[]): string[] {
    const filled = (file: string) => (this.disk.files.get(file)?.text ?? '') !== ''
    const top = [...this.disk.files.keys()].filter((file) => !file.includes('/') && wanted(file) && filled(file))
    const nested = [...new Set(named.map(clipName))].filter(
      (name): name is string => name !== null && name.includes('/') && wanted(name.slice(name.lastIndexOf('/') + 1)) && filled(name),
    )
    return [...top, ...nested].sort()
  }

  async getClipUrl(file: string): Promise<string | null> {
    const entry = this.disk.files.get(file)
    return entry ? URL.createObjectURL(new Blob([entry.text])) : null
  }

  async getClipModified(file: string): Promise<number | null> {
    return this.modifiedOf(file)
  }

  async getRenderUrl(): Promise<{ url: string; modified: number } | null> {
    const entry = this.disk.files.get(this.files.render)
    return entry ? { url: URL.createObjectURL(new Blob([entry.text])), modified: entry.modified } : null
  }

  watch(onChange: (kind: ChangeKind) => void, _intervalMs?: number, known: Partial<Record<ChangeKind, number | null>> = {}): () => void {
    const seen = new Map<string, number | null>()
    const files = this.files
    for (const kind of Object.keys(files) as ChangeKind[]) {
      const file = files[kind]
      seen.set(file, kind in known ? (known[kind] ?? null) : this.modifiedOf(file))
    }
    const watcher: Watcher = { files, onChange, seen }
    this.disk.watchers.add(watcher)
    return () => {
      this.disk.watchers.delete(watcher)
    }
  }

  private put(file: string, text: string): number {
    this.disk.clock += 10
    this.disk.files.set(file, { text, modified: this.disk.clock })
    return this.disk.clock
  }

  private modifiedOf(file: string): number | null {
    return this.disk.files.get(file)?.modified ?? null
  }

  private read(file: string): FileRead | null {
    const entry = this.disk.files.get(file)
    return entry ? { text: entry.text, modified: entry.modified } : null
  }

  /** A write made by the store itself: every watcher is told not to report it. */
  private writeOwn(file: string, text: string): number {
    const modified = this.put(file, text)
    for (const watcher of this.disk.watchers) watcher.seen.set(file, modified)
    return modified
  }
}
