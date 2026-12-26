import { clipName } from '../core/clipName'
import type { Layer, ReelSettings, RenderStatus, Summary, Transcript } from '../core/types'
import { parseLayers, parseStatus, parseStyle, parseSummary } from './parse'
import { WATCHED_FILES, isClipName, isMediaName } from './ProjectStore'
import { WriteConflictError } from './ProjectStore'
import type { ChangeKind, FileRead, LayersRead, ProjectStore, StyleReading } from './ProjectStore'
import { SettingsFile } from './SettingsFile'
import { TranscriptFiles } from './TranscriptFiles'

interface Watcher {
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
  private readonly files = new Map<string, { text: string; modified: number }>()
  private readonly watchers = new Set<Watcher>()
  private clock = 1000
  private layersRest: Record<string, unknown> = {}
  private readonly settingsFile = new SettingsFile()
  private readonly transcripts = new TranscriptFiles({
    open: async (path) => {
      const entry = this.files.get(path)
      return entry ? { modified: entry.modified, text: async () => entry.text } : null
    },
    write: async (path, text) => this.put(path, text),
  })

  constructor(init: { name: string; files: Record<string, string> }) {
    this.name = init.name
    for (const [file, text] of Object.entries(init.files)) this.put(file, text)
  }

  /** Someone other than the store changes a file. The next `tick` reports it. */
  externalWrite(file: string, text: string): void {
    this.put(file, text)
  }

  /** Someone other than the store deletes a file. */
  externalDelete(file: string): void {
    this.files.delete(file)
  }

  /** One poll of every watcher, synchronously (a real store would poll on a timer). */
  tick(): void {
    for (const watcher of this.watchers) {
      for (const kind of Object.keys(WATCHED_FILES) as ChangeKind[]) {
        const file = WATCHED_FILES[kind]
        const current = this.modifiedOf(file)
        if (current !== watcher.seen.get(file)) {
          watcher.seen.set(file, current)
          watcher.onChange(kind)
        }
      }
    }
  }

  async readCuts(): Promise<FileRead | null> {
    return this.read('cuts.txt')
  }

  async writeCuts(text: string, expectedModified?: number | null): Promise<number> {
    this.expect('cuts.txt', expectedModified)
    return this.writeOwn('cuts.txt', text)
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
    return this.settingsFile.read(this.read('reel.settings.json')?.text ?? null)
  }

  async writeSettings(settings: ReelSettings): Promise<void> {
    const { text, all } = this.settingsFile.merge(this.read('reel.settings.json')?.text ?? null, settings)
    if (all) this.writeOwn('reel.settings.json', text)
    else this.put('reel.settings.json', text)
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
    const file = this.files.get('style.json')
    if (!file) return null
    const sheet = this.files.get('style-sheet.jpg')
    return { profile: parseStyle(file.text), modified: file.modified, sheetUrl: sheet ? URL.createObjectURL(new Blob([sheet.text])) : null }
  }

  async listClips(named: string[] = []): Promise<string[]> {
    return this.list(isClipName, named)
  }

  async listMedia(named: string[] = []): Promise<string[]> {
    return this.list(isMediaName, named)
  }

  private list(wanted: (name: string) => boolean, named: string[]): string[] {
    const top = [...this.files.keys()].filter((file) => !file.includes('/') && wanted(file))
    const nested = [...new Set(named.map(clipName))].filter(
      (name): name is string => name !== null && name.includes('/') && wanted(name.slice(name.lastIndexOf('/') + 1)) && this.files.has(name),
    )
    return [...top, ...nested].sort()
  }

  async getClipUrl(file: string): Promise<string | null> {
    const entry = this.files.get(file)
    return entry ? URL.createObjectURL(new Blob([entry.text])) : null
  }

  async getRenderUrl(): Promise<{ url: string; modified: number } | null> {
    const entry = this.files.get(WATCHED_FILES.render)
    return entry ? { url: URL.createObjectURL(new Blob([entry.text])), modified: entry.modified } : null
  }

  watch(onChange: (kind: ChangeKind) => void, _intervalMs?: number, known: Partial<Record<ChangeKind, number | null>> = {}): () => void {
    const seen = new Map<string, number | null>()
    for (const kind of Object.keys(WATCHED_FILES) as ChangeKind[]) {
      const file = WATCHED_FILES[kind]
      seen.set(file, kind in known ? (known[kind] ?? null) : this.modifiedOf(file))
    }
    const watcher: Watcher = { onChange, seen }
    this.watchers.add(watcher)
    return () => {
      this.watchers.delete(watcher)
    }
  }

  private put(file: string, text: string): number {
    this.clock += 10
    this.files.set(file, { text, modified: this.clock })
    return this.clock
  }

  private modifiedOf(file: string): number | null {
    return this.files.get(file)?.modified ?? null
  }

  private read(file: string): FileRead | null {
    const entry = this.files.get(file)
    return entry ? { text: entry.text, modified: entry.modified } : null
  }

  /** A write made by the store itself: every watcher is told not to report it. */
  private writeOwn(file: string, text: string): number {
    const modified = this.put(file, text)
    for (const watcher of this.watchers) watcher.seen.set(file, modified)
    return modified
  }
}
