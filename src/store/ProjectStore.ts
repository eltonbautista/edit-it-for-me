import { isPicture } from '../core/layers'
import { SHORTS_FOLDER } from '../core/shorts'
import type { Layer, ReelSettings, RenderStatus, StyleProfile, Summary, Transcript } from '../core/types'

/** What changed on disk. Maps to cuts.txt, layers.json, summary.json, reel.settings.json, reel.mp4 and status.json. */
export type ChangeKind = 'cuts' | 'layers' | 'summary' | 'settings' | 'render' | 'status'

/** File name behind each kind of change. */
export const WATCHED_FILES: Record<ChangeKind, string> = {
  cuts: 'cuts.txt',
  layers: 'layers.json',
  summary: 'summary.json',
  settings: 'reel.settings.json',
  render: 'reel.mp4',
  status: 'status.json',
}

/** The three files that are a version's own: the main video's, or a short's. Everything else in the folder is shared. */
export function versionFiles(short: string | null): Record<'cuts' | 'settings' | 'render', string> {
  const { cuts, settings, render } = WATCHED_FILES
  if (short === null) return { cuts, settings, render }
  const stem = `${SHORTS_FOLDER}/${short}`
  return { cuts: `${stem}.txt`, settings: `${stem}.settings.json`, render: `${stem}.mp4` }
}

export const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.webm', '.mts']

/** A video or picture that can be B-roll: not hidden, not the render, not the reference's contact sheet. */
export function isMediaName(name: string): boolean {
  const lower = name.toLowerCase()
  if (name.startsWith('.') || lower === WATCHED_FILES.render || lower === 'style-sheet.jpg') return false
  return isPicture(lower) || VIDEO_EXTENSIONS.some((end) => lower.endsWith(end))
}

/** A write was refused because the file is not the version the caller last saw: someone else wrote it. */
export class WriteConflictError extends Error {
  constructor(file = 'cuts.txt') {
    super(`${file} changed on disk since it was loaded`)
    this.name = 'WriteConflictError'
  }
}

/** The project folder itself is not where it was, so a file in it that can't be found says nothing about the file. */
export class FolderGoneError extends Error {
  constructor(folder: string) {
    super(`The folder "${folder}" can't be found: it was moved, renamed or deleted. Open it from where it is now.`)
    this.name = 'FolderGoneError'
  }
}

/** The reference breakdown (style.json) and, when there is one, its contact sheet as an object URL the caller revokes. */
export interface StyleReading {
  profile: StyleProfile
  /** lastModified of style.json: the same value means nothing new was written. */
  modified: number
  sheetUrl: string | null
}

export interface LayersRead {
  layers: Layer[]
  modified: number
}

/** A new clip being written. */
export interface Recording {
  /** The file's name: the one asked for, or when that was taken the next free one. */
  readonly name: string
  write(chunk: Blob): Promise<void>
  /** Puts what was written in the file. Until then the file is empty, and it stays so if the page is closed. */
  close(): Promise<void>
  /** Takes the file away again. */
  abort(): Promise<void>
}

export interface FileRead {
  text: string
  /** lastModified in ms. Changes whenever the file is written, by anyone. */
  modified: number
}

/**
 * Everything the app knows about a project folder. This is the ONLY place that touches the file system:
 * the browser implementation (FsAccessStore) uses the File System Access API, a later one can talk to a server.
 */
export interface ProjectStore {
  /** The folder's name, e.g. "kampot-trip". */
  readonly name: string
  /** The short this store's cuts, settings and render are; null for the main video. */
  readonly short: string | null
  /** The shorts in the folder, by name. */
  listShorts(): Promise<string[]>
  /** The same folder with a short's cut list, settings and render in place of the main ones. */
  forShort(name: string): ProjectStore
  /** Writes a new short. Rejects a bad or taken name, never writes over a file, and leaves no half-made short. */
  createShort(name: string, cuts: string, settings: ReelSettings): Promise<void>
  /** null when cuts.txt does not exist yet. */
  readCuts(): Promise<FileRead | null>
  /**
   * Creates or overwrites cuts.txt. Returns the new `modified`, which equals what readCuts reports next.
   * With `expectedModified` (the `modified` the caller last read, or null if there was no file) the write is
   * refused with a WriteConflictError when the file on disk is a different version, so it never overwrites silently.
   */
  writeCuts(text: string, expectedModified?: number | null): Promise<number>
  /** null when there is no layers.json. Rejects with an Error saying what is wrong when it is not valid. */
  readLayers(): Promise<LayersRead | null>
  /**
   * Creates or overwrites layers.json and returns the new `modified`. Refused like writeCuts when the file is not the
   * `expectedModified` one. Anything else the file held when last read is written back with it. Rejects layers that
   * would not be read back.
   */
  writeLayers(layers: Layer[], expectedModified?: number | null): Promise<number>
  /** null when summary.json does not exist. Rejects with an Error when it exists but is not valid. */
  readSummary(): Promise<Summary | null>
  /** null when reel.settings.json does not exist; otherwise the file merged over DEFAULT_SETTINGS. Rejects when invalid. */
  readSettings(): Promise<ReelSettings | null>
  writeSettings(settings: ReelSettings): Promise<void>
  /** What reel.py last said it was doing (status.json). null when there is none, or it cannot be read. */
  readStatus(): Promise<RenderStatus | null>
  /**
   * The transcripts of `clips` (paths as cuts.txt writes them), keyed by clipName. A clip with no transcript, or an
   * invalid one, is left out. An unchanged file gives the same object as the last read.
   */
  readTranscripts(clips: string[], unreadable?: (clip: string) => void): Promise<Record<string, Transcript>>
  /**
   * Creates or overwrites transcripts/<clip>.json. With `replaces` (an object this store read or wrote) it is refused
   * with a WriteConflictError when the file has changed since, or is gone. Rejects a transcript the scripts would.
   */
  writeTranscript(transcript: Transcript, replaces?: Transcript): Promise<void>
  /** The user's editing plan (plan.txt) for Claude to read. null when the file does not exist. */
  readPlan(): Promise<FileRead | null>
  /** Creates or overwrites plan.txt and returns the new `modified`. Last write wins: there is no conflict check. */
  writePlan(text: string): Promise<number>
  /** style.json from style.py, with its contact sheet. null when there is none yet. Rejects with an Error when it is not valid. */
  readStyle(): Promise<StyleReading | null>
  /**
   * A new video file in the folder, to write piece by piece. It never writes over a file. It is not listed as a clip
   * until it is closed.
   */
  createRecording(name: string): Promise<Recording>
  /**
   * Video file names in the folder, sorted, skipping hidden files, empty files (a recording going on) and reel.mp4
   * (the render, not a source clip).
   * Subfolders are not searched: of the files in `named` (the cuts' clips), those in one are added when they are there.
   */
  listClips(named?: string[]): Promise<string[]>
  /** As listClips, for what can be B-roll: videos and pictures (`named`: the files layers.json shows). */
  listMedia(named?: string[]): Promise<string[]>
  /** An object URL a <video> can play, or null if the clip is not in the folder. The caller revokes it. */
  getClipUrl(file: string): Promise<string | null>
  /** When the clip last changed, which tells a replaced file from the same one; null when it is not there. */
  getClipModified(file: string): Promise<number | null>
  /** reel.mp4 as an object URL plus its `modified`, or null when there is no render yet. The caller revokes it. */
  getRenderUrl(): Promise<{ url: string; modified: number } | null>
  /**
   * Calls onChange(kind) when a watched file is created or changed by someone else. The store's own writes are
   * not reported. Returns a function that stops watching.
   * `known` holds the `modified` the caller already read for a file (null = it did not exist): a file that
   * differs from that at the first poll is reported, so a change made between the read and the watch is not lost.
   */
  watch(onChange: (kind: ChangeKind) => void, intervalMs?: number, known?: Partial<Record<ChangeKind, number | null>>): () => void
}

/** True for a source video clip: a video extension (any case), not hidden, and not the render (reel.mp4). */
export function isClipName(name: string): boolean {
  if (name.startsWith('.') || name === WATCHED_FILES.render) return false
  const dot = name.lastIndexOf('.')
  return dot >= 0 && VIDEO_EXTENSIONS.includes(name.slice(dot).toLowerCase())
}
