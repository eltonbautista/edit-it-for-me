import type { Layer, ReelSettings, RenderStatus, Summary, Transcript } from '../core/types'
import { parseLayers, parseStatus, parseStyle, parseSummary } from './parse'
import { WATCHED_FILES, FolderGoneError, WriteConflictError, isClipName, isMediaName, versionFiles } from './ProjectStore'
import type { ChangeKind, FileRead, LayersRead, ProjectStore, Recording, StyleReading } from './ProjectStore'
import { freeName } from './freeName'
import { writeShort } from './newShort'
import { SettingsFile } from './SettingsFile'
import { TranscriptFiles } from './TranscriptFiles'
import { clipName } from '../core/clipName'
import { SHORTS_FOLDER, shortNameProblem, shortNames } from '../core/shorts'

const READ_WRITE = { mode: 'readwrite' } as const

/** The user's editing plan for Claude. Not a watched file: only the app writes it. */
const PLAN_FILE = 'plan.txt'

/** How often a file is opened again when it is replaced while being read. */
const TRIES = 5

/** How long before a file that seems to have gone is looked for again: one being replaced is missing for a moment. */
const SECOND_LOOK_MS = 150

/** What each watcher last saw: file name -> lastModified (null = missing). Undefined until its first poll. */
type Seen = Map<string, number | null>

/** A project folder opened through the browser's File System Access API. */
export class FsAccessStore implements ProjectStore {
  /** Kept so the folder can be saved in the recent-projects list. */
  readonly handle: FileSystemDirectoryHandle
  readonly short: string | null
  /** The file behind each kind of change, for the version this store is. */
  private readonly files: Record<ChangeKind, string>
  /** One entry per active watch(); our own writes update all of them so they are not reported. */
  private readonly watchers = new Set<Seen>()
  /** The files that were there when last looked for. */
  private readonly there = new Set<string>()
  /** What layers.json held besides its list when last read. */
  private layersRest: Record<string, unknown> = {}
  private readonly settingsFile = new SettingsFile()
  private readonly transcripts = new TranscriptFiles({
    open: (path) => this.openNested(path),
    write: (path, text) => this.write(path, text),
  })

  constructor(handle: FileSystemDirectoryHandle, short: string | null = null) {
    this.handle = handle
    this.short = short
    this.files = { ...WATCHED_FILES, ...versionFiles(short) }
  }

  get name(): string {
    return this.handle.name
  }

  async listShorts(): Promise<string[]> {
    return shortNames(await this.shortFiles())
  }

  forShort(name: string): FsAccessStore {
    const problem = shortNameProblem(name)
    if (problem) throw new Error(problem)
    return new FsAccessStore(this.handle, name)
  }

  async createShort(name: string, cuts: string, settings: ReelSettings): Promise<void> {
    await writeShort(
      {
        list: () => this.shortFiles(),
        write: (path, text) => this.write(path, text),
        remove: async (path) => {
          const found = await this.folderOf(path)
          await found.folder.removeEntry(found.name)
        },
      },
      name, cuts, settings,
    )
  }

  private async shortFiles(): Promise<string[]> {
    const names: string[] = []
    try {
      const folder = await this.handle.getDirectoryHandle(SHORTS_FOLDER)
      for await (const entry of folder.values()) if (entry.kind === 'file') names.push(entry.name)
    } catch (error) {
      if (!(error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError'))) throw error
    }
    return names
  }

  async readCuts(): Promise<FileRead | null> {
    return this.readFile(this.files.cuts)
  }

  async writeCuts(text: string, expectedModified?: number | null): Promise<number> {
    await this.expect(this.files.cuts, expectedModified)
    return this.writeOwn(this.files.cuts, text)
  }

  async readLayers(): Promise<LayersRead | null> {
    const file = await this.readFile(WATCHED_FILES.layers)
    if (!file) return null
    const { layers, rest } = parseLayers(file.text)
    this.layersRest = rest
    return { layers, modified: file.modified }
  }

  async writeLayers(layers: Layer[], expectedModified?: number | null): Promise<number> {
    const text = JSON.stringify({ ...this.layersRest, version: 1, layers }, null, 2) + '\n'
    parseLayers(text)
    await this.expect(WATCHED_FILES.layers, expectedModified)
    return this.writeOwn(WATCHED_FILES.layers, text)
  }

  /** Refuses to go on when the file is there and is not the version the caller last saw. */
  private async expect(name: string, modified: number | null | undefined): Promise<void> {
    if (modified === undefined) return
    const current = (await this.getFile(name))?.lastModified ?? null
    if (current !== null && current !== modified) throw new WriteConflictError(name)
  }

  async readSummary(): Promise<Summary | null> {
    const file = await this.readFile(WATCHED_FILES.summary)
    return file ? parseSummary(file.text) : null
  }

  async readSettings(): Promise<ReelSettings | null> {
    const file = await this.readFile(this.files.settings)
    return this.settingsFile.read(file?.text ?? null)
  }

  async writeSettings(settings: ReelSettings): Promise<void> {
    const file = await this.readFile(this.files.settings)
    const { text, all } = this.settingsFile.merge(file?.text ?? null, settings)
    // with someone else's change in it, the write is left for the watch to report, so that the app reads it
    if (all) await this.writeOwn(this.files.settings, text)
    else await this.write(this.files.settings, text)
    this.settingsFile.wrote(settings)
  }

  async readStatus(): Promise<RenderStatus | null> {
    try {
      const file = await this.readFile(WATCHED_FILES.status)
      return file ? parseStatus(file.text) : null
    } catch {
      return null // the next write is seen by the watch
    }
  }

  async readTranscripts(clips: string[], unreadable?: (clip: string) => void): Promise<Record<string, Transcript>> {
    return this.transcripts.read(clips, unreadable)
  }

  async writeTranscript(transcript: Transcript, replaces?: Transcript): Promise<void> {
    await this.transcripts.write(transcript, replaces)
  }

  async readPlan(): Promise<FileRead | null> {
    return this.readFile(PLAN_FILE)
  }

  async writePlan(text: string): Promise<number> {
    return this.writeOwn(PLAN_FILE, text)
  }

  async readStyle(): Promise<StyleReading | null> {
    const file = await this.readFile('style.json')
    if (!file) return null
    const sheet = await this.getFile('style-sheet.jpg')
    return { profile: parseStyle(file.text), modified: file.modified, sheetUrl: sheet ? URL.createObjectURL(sheet) : null }
  }

  async createRecording(wanted: string): Promise<Recording> {
    const name = await freeName(wanted, async (each) => {
      try {
        await this.handle.getFileHandle(each)
        return true
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotFoundError') return false
        if (error instanceof DOMException && error.name === 'TypeMismatchError') return true // a folder has the name
        throw error
      }
    })
    const file = await this.handle.getFileHandle(name, { create: true })
    const remove = () => this.handle.removeEntry(name)
    let writable: FileSystemWritableFileStream
    try {
      writable = await file.createWritable()
    } catch (error) {
      await remove().catch(() => {})
      throw error
    }
    // The browser keeps what is written in a file of its own and puts it here on close().
    return {
      name,
      write: (chunk) => writable.write(chunk),
      close: () => writable.close(),
      abort: async () => {
        await writable.abort().catch(() => {}) // it may have failed already
        await remove()
      },
    }
  }

  async listClips(named: string[] = []): Promise<string[]> {
    return this.list(isClipName, named)
  }

  async listMedia(named: string[] = []): Promise<string[]> {
    return this.list(isMediaName, named)
  }

  /** The files of a kind: those in the folder itself, and the `named` ones that are in a subfolder. */
  private async list(wanted: (name: string) => boolean, named: string[]): Promise<string[]> {
    const names: string[] = []
    for await (const entry of this.handle.values()) {
      if (entry.kind === 'file' && wanted(entry.name) && (await isFilled(entry))) names.push(entry.name)
    }
    for (const name of new Set(named.map(clipName))) {
      if (name?.includes('/') && wanted(name.slice(name.lastIndexOf('/') + 1)) && (await this.openNested(name))?.size) names.push(name)
    }
    return names.sort()
  }

  async getClipUrl(file: string): Promise<string | null> {
    const found = await this.getFile(file)
    return found ? URL.createObjectURL(found) : null
  }

  async getClipModified(file: string): Promise<number | null> {
    return (await this.getFile(file))?.lastModified ?? null
  }

  async getRenderUrl(): Promise<{ url: string; modified: number } | null> {
    const found = await this.getFile(this.files.render)
    return found ? { url: URL.createObjectURL(found), modified: found.lastModified } : null
  }

  watch(onChange: (kind: ChangeKind) => void, intervalMs = 1000, known: Partial<Record<ChangeKind, number | null>> = {}): () => void {
    const seen: Seen = new Map()
    for (const kind of Object.keys(known) as ChangeKind[]) seen.set(this.files[kind], known[kind] ?? null)
    let polling = false
    let gone = false
    this.watchers.add(seen)

    const poll = async () => {
      if (polling) return // a slow poll must not overlap the next one
      polling = true
      try {
        for (const kind of Object.keys(this.files) as ChangeKind[]) {
          const name = this.files[kind]
          const current = (await this.getFile(name))?.lastModified ?? null
          const before = seen.get(name)
          seen.set(name, current)
          // The first look at a file with nothing known about it only sets the baseline.
          if (before !== undefined && before !== current) onChange(kind)
        }
        gone = false
      } catch (error) {
        if (!(error instanceof FolderGoneError)) throw error
        if (!gone) onChange('cuts') // reading it says what has happened, once
        gone = true
      } finally {
        polling = false
      }
    }

    const timer = setInterval(() => void poll().catch(() => {}), intervalMs)
    return () => {
      clearInterval(timer)
      this.watchers.delete(seen)
    }
  }

  /**
   * The text of a file and the time of the version read; null if there is none. The browser refuses to read a File
   * that has been replaced since it was opened (the render command and editors save that way), so it is opened again.
   */
  private async readFile(path: string): Promise<FileRead | null> {
    for (let tries = 1; ; tries++) {
      const file = await this.getFile(path)
      if (!file) return null
      try {
        return { text: await file.text(), modified: file.lastModified }
      } catch (error) {
        const replaced = error instanceof DOMException && (error.name === 'NotReadableError' || error.name === 'NotFoundError')
        if (tries === TRIES || !replaced) throw error
      }
    }
  }

  /** The file at a name or "/" path, or null if it does not exist. Any other error is a real problem and propagates. */
  private getFile(path: string): Promise<File | null> {
    return this.lookFor(path, () => this.find(path))
  }

  /**
   * A file that was there, and cuts.txt always, only counts as gone when a second look misses it too: an editor or a
   * script replacing it leaves a moment with no file, which must not be read as an empty one.
   */
  private async lookFor<T>(path: string, look: () => Promise<T | null>): Promise<T | null> {
    let found = await look()
    if (!found && (this.there.has(path) || path === this.files.cuts)) {
      await new Promise((resolve) => setTimeout(resolve, SECOND_LOOK_MS))
      found = await look()
    }
    if (found) this.there.add(path)
    else this.there.delete(path)
    return found
  }

  private async find(path: string): Promise<File | null> {
    try {
      const { folder, name } = await this.folderOf(path)
      return await (await folder.getFileHandle(name)).getFile()
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      await this.stillThere()
      return null
    }
  }

  /** Throws when the project folder itself has gone: listing it is the one way the browser says so. */
  private async stillThere(): Promise<void> {
    try {
      await this.handle.values().next()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') throw new FolderGoneError(this.name)
      throw error
    }
  }

  /** The folder a "/" path's file is in, and the file's name. */
  private async folderOf(path: string, create = false) {
    const parts = path.split('/')
    const name = parts.pop()!
    let folder = this.handle
    for (const part of parts) folder = await folder.getDirectoryHandle(part, { create })
    return { folder, name }
  }

  /** A file in a subfolder; null if it is not there, or its path is not one the browser can have a file at. */
  private openNested(path: string) {
    return this.lookFor(path, () => this.findNested(path))
  }

  private async findNested(path: string) {
    try {
      const { folder, name } = await this.folderOf(path)
      const file = await (await folder.getFileHandle(name)).getFile()
      return { modified: file.lastModified, size: file.size, text: async () => (await this.readFile(path))?.text ?? '' }
    } catch (error) {
      // TypeMismatch: a file where a folder should be, or the reverse. TypeError: a name the browser does not allow.
      if (error instanceof TypeError) return null
      if (error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'TypeMismatchError')) return null
      throw error
    }
  }

  /** Creates or overwrites the file at a name or "/" path, making any folders on the way. */
  private async write(path: string, text: string): Promise<number> {
    const { folder, name } = await this.folderOf(path, true)
    return writeFile(folder, name, text)
  }

  /** Writes a file, then tells every watcher this change was ours. Returns the new lastModified. */
  private async writeOwn(name: string, text: string): Promise<number> {
    const modified = await this.write(name, text)
    this.there.add(name)
    for (const seen of this.watchers) seen.set(name, modified)
    return modified
  }
}

/** Not empty. One that goes while the folder is being listed counts as filled: the next listing has it right. */
async function isFilled(entry: FileSystemFileHandle): Promise<boolean> {
  try {
    return (await entry.getFile()).size > 0
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return true
    throw error
  }
}

/** Creates or overwrites a file and returns its new lastModified. */
async function writeFile(folder: FileSystemDirectoryHandle, name: string, text: string): Promise<number> {
  const fileHandle = await folder.getFileHandle(name, { create: true })
  const writable = await fileHandle.createWritable()
  await writable.write(text)
  await writable.close() // nothing reaches the disk until close()
  return (await fileHandle.getFile()).lastModified
}

/** Shows the browser's folder picker. Returns null if the person closes it without choosing (an AbortError). */
export async function openProjectFolder(): Promise<FsAccessStore | null> {
  try {
    return new FsAccessStore(await showDirectoryPicker(READ_WRITE))
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null
    throw error
  }
}

/** Reopens a saved folder. Returns 'needs-permission' (never asks, never throws) when read-write access is not granted. */
export async function reopen(handle: FileSystemDirectoryHandle): Promise<FsAccessStore | 'needs-permission'> {
  return (await handle.queryPermission(READ_WRITE)) === 'granted' ? new FsAccessStore(handle) : 'needs-permission'
}

/** Asks the browser for read-write access (must be called from a click). Returns the store, or null if refused. */
export async function grantPermission(handle: FileSystemDirectoryHandle): Promise<FsAccessStore | null> {
  return (await handle.requestPermission(READ_WRITE)) === 'granted' ? new FsAccessStore(handle) : null
}
