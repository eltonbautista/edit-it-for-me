import type { ReelSettings, Summary } from '../core/types'
import type { ChangeKind, FileRead, ProjectStore } from './ProjectStore'

// TODO(human): implement FsAccessStore (and the three functions below it) so that
// src/store/FsAccessStore.test.ts passes. Everything throws until you do. Delete this comment when you are done.
//
// Tools you already have:
//  - parseSummary / parseSettings from './parse' (validate and merge defaults; they throw clear errors)
//  - isClipName, WATCHED_FILES, ChangeKind from './ProjectStore'
//  - src/test/fakeFs.ts shows exactly which handle methods the tests provide

/** A project folder opened through the browser's File System Access API. */
export class FsAccessStore implements ProjectStore {
  /** Kept so the folder can be saved in the recent-projects list. */
  readonly handle: FileSystemDirectoryHandle

  constructor(handle: FileSystemDirectoryHandle) {
    this.handle = handle
  }

  get name(): string {
    return this.handle.name
  }

  async readCuts(): Promise<FileRead | null> {
    throw new Error('FsAccessStore.readCuts is not implemented yet')
  }

  async writeCuts(_text: string): Promise<number> {
    throw new Error('FsAccessStore.writeCuts is not implemented yet')
  }

  async readSummary(): Promise<Summary | null> {
    throw new Error('FsAccessStore.readSummary is not implemented yet')
  }

  async readSettings(): Promise<ReelSettings | null> {
    throw new Error('FsAccessStore.readSettings is not implemented yet')
  }

  async writeSettings(_settings: ReelSettings): Promise<void> {
    throw new Error('FsAccessStore.writeSettings is not implemented yet')
  }

  async listClips(): Promise<string[]> {
    throw new Error('FsAccessStore.listClips is not implemented yet')
  }

  async getClipUrl(_file: string): Promise<string | null> {
    throw new Error('FsAccessStore.getClipUrl is not implemented yet')
  }

  async getRenderUrl(): Promise<{ url: string; modified: number } | null> {
    throw new Error('FsAccessStore.getRenderUrl is not implemented yet')
  }

  watch(_onChange: (kind: ChangeKind) => void, _intervalMs?: number): () => void {
    throw new Error('FsAccessStore.watch is not implemented yet')
  }
}

/** Shows the browser's folder picker. Returns null if the person closes it without choosing (an AbortError). */
export async function openProjectFolder(): Promise<FsAccessStore | null> {
  throw new Error('openProjectFolder is not implemented yet')
}

/** Reopens a saved folder. Returns 'needs-permission' (never asks, never throws) when read-write access is not granted. */
export async function reopen(_handle: FileSystemDirectoryHandle): Promise<FsAccessStore | 'needs-permission'> {
  throw new Error('reopen is not implemented yet')
}

/** Asks the browser for read-write access (must be called from a click). Returns the store, or null if refused. */
export async function grantPermission(_handle: FileSystemDirectoryHandle): Promise<FsAccessStore | null> {
  throw new Error('grantPermission is not implemented yet')
}
