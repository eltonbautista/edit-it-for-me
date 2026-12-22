import type { ReelSettings, RenderStatus, Summary } from '../core/types'
import { parseSettings, parseStatus, parseStyle, parseSummary } from './parse'
import { WATCHED_FILES, WriteConflictError, isClipName } from './ProjectStore'
import type { ChangeKind, FileRead, ProjectStore, StyleReading } from './ProjectStore'

const READ_WRITE = { mode: 'readwrite' } as const

/** The user's editing plan for Claude. Not a watched file: only the app writes it. */
const PLAN_FILE = 'plan.txt'

/** What each watcher last saw: file name -> lastModified (null = missing). Undefined until its first poll. */
type Seen = Map<string, number | null>

/** A project folder opened through the browser's File System Access API. */
export class FsAccessStore implements ProjectStore {
  /** Kept so the folder can be saved in the recent-projects list. */
  readonly handle: FileSystemDirectoryHandle
  /** One entry per active watch(); our own writes update all of them so they are not reported. */
  private readonly watchers = new Set<Seen>()

  constructor(handle: FileSystemDirectoryHandle) {
    this.handle = handle
  }

  get name(): string {
    return this.handle.name
  }

  async readCuts(): Promise<FileRead | null> {
    const file = await this.getFile(WATCHED_FILES.cuts)
    return file ? { text: await file.text(), modified: file.lastModified } : null
  }

  async writeCuts(text: string, expectedModified?: number | null): Promise<number> {
    if (expectedModified !== undefined) {
      const current = (await this.getFile(WATCHED_FILES.cuts))?.lastModified ?? null
      if (current !== null && current !== expectedModified) throw new WriteConflictError()
    }
    return this.writeOwn(WATCHED_FILES.cuts, text)
  }

  async readSummary(): Promise<Summary | null> {
    const file = await this.getFile(WATCHED_FILES.summary)
    return file ? parseSummary(await file.text()) : null
  }

  async readSettings(): Promise<ReelSettings | null> {
    const file = await this.getFile(WATCHED_FILES.settings)
    return file ? parseSettings(await file.text()) : null
  }

  async writeSettings(settings: ReelSettings): Promise<void> {
    await this.writeOwn(WATCHED_FILES.settings, JSON.stringify(settings, null, 2) + '\n')
  }

  async readStatus(): Promise<RenderStatus | null> {
    try {
      const file = await this.getFile(WATCHED_FILES.status)
      return file ? parseStatus(await file.text()) : null
    } catch {
      return null // e.g. replaced while being read: the next write is seen by the watch
    }
  }

  async readPlan(): Promise<FileRead | null> {
    const file = await this.getFile(PLAN_FILE)
    return file ? { text: await file.text(), modified: file.lastModified } : null
  }

  async writePlan(text: string): Promise<number> {
    return this.writeOwn(PLAN_FILE, text)
  }

  async readStyle(): Promise<StyleReading | null> {
    const file = await this.getFile('style.json')
    if (!file) return null
    const sheet = await this.getFile('style-sheet.jpg')
    return { profile: parseStyle(await file.text()), modified: file.lastModified, sheetUrl: sheet ? URL.createObjectURL(sheet) : null }
  }

  async listClips(): Promise<string[]> {
    const names: string[] = []
    for await (const entry of this.handle.values()) {
      if (entry.kind === 'file' && isClipName(entry.name)) names.push(entry.name)
    }
    return names.sort()
  }

  async getClipUrl(file: string): Promise<string | null> {
    const found = await this.getFile(file)
    return found ? URL.createObjectURL(found) : null
  }

  async getRenderUrl(): Promise<{ url: string; modified: number } | null> {
    const found = await this.getFile(WATCHED_FILES.render)
    return found ? { url: URL.createObjectURL(found), modified: found.lastModified } : null
  }

  watch(onChange: (kind: ChangeKind) => void, intervalMs = 1000, known: Partial<Record<ChangeKind, number | null>> = {}): () => void {
    const seen: Seen = new Map()
    for (const kind of Object.keys(known) as ChangeKind[]) seen.set(WATCHED_FILES[kind], known[kind] ?? null)
    let polling = false
    this.watchers.add(seen)

    const poll = async () => {
      if (polling) return // a slow poll must not overlap the next one
      polling = true
      try {
        for (const kind of Object.keys(WATCHED_FILES) as ChangeKind[]) {
          const name = WATCHED_FILES[kind]
          const current = (await this.getFile(name))?.lastModified ?? null
          const before = seen.get(name)
          seen.set(name, current)
          // The first look at a file with nothing known about it only sets the baseline.
          if (before !== undefined && before !== current) onChange(kind)
        }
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

  /** The file, or null if it does not exist. Any other error is a real problem and propagates. */
  private async getFile(name: string): Promise<File | null> {
    try {
      return await (await this.handle.getFileHandle(name)).getFile()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return null
      throw error
    }
  }

  /** Writes a file, then tells every watcher this change was ours. Returns the new lastModified. */
  private async writeOwn(name: string, text: string): Promise<number> {
    const fileHandle = await this.handle.getFileHandle(name, { create: true })
    const writable = await fileHandle.createWritable()
    await writable.write(text)
    await writable.close() // nothing reaches the disk until close()
    const modified = (await fileHandle.getFile()).lastModified
    for (const seen of this.watchers) seen.set(name, modified)
    return modified
  }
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
