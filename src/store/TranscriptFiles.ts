import { clipName } from '../core/clipName'
import type { Transcript } from '../core/types'
import { parseTranscript } from './parse'
import { WriteConflictError } from './ProjectStore'

/** How a store reaches one file, given as a "/" path from the project folder. */
export interface FileAccess {
  /** null when there is no such file. `text` reads the content, so it is only read when needed. */
  open(path: string): Promise<{ modified: number; text(): Promise<string> } | null>
  /** Creates any folders on the way. Returns the new `modified`. */
  write(path: string, text: string): Promise<number>
}

const pathOf = (clip: string) => `transcripts/${clip}.json`

/**
 * The transcript rules both stores share. It remembers what it last read or wrote for each clip, so an unchanged file
 * (about 1 MB for an hour of talk) is not parsed again, and a write can tell whether the file is still that version.
 */
export class TranscriptFiles {
  private readonly files: FileAccess
  private readonly known = new Map<string, { modified: number; transcript: Transcript | null }>()

  constructor(files: FileAccess) {
    this.files = files
  }

  /**
   * The transcripts of these clips that can be read. `unreadable` is told of each file that is there but can't be
   * read or is no transcript; one that can't be read just now is given as it was last read.
   */
  async read(clips: string[], unreadable?: (clip: string) => void): Promise<Record<string, Transcript>> {
    const found: [string, Transcript][] = []
    for (const clip of clips) {
      const name = clipName(clip)
      if (name === null) continue
      try {
        const file = await this.files.open(pathOf(name))
        if (!file) continue
        let entry = this.known.get(name)
        if (entry?.modified !== file.modified) {
          const parsed = parseTranscript(await file.text())
          // Where the file is says which clip it is for, so a write goes back to the same file.
          entry = { modified: file.modified, transcript: parsed && { ...parsed, clip: name } }
          this.known.set(name, entry)
        }
        if (entry.transcript) found.push([name, entry.transcript])
        else unreadable?.(name)
      } catch (error) {
        console.error(error)
        unreadable?.(name)
        const before = this.known.get(name)?.transcript
        if (before) found.push([name, before])
      }
    }
    return Object.fromEntries(found)
  }

  async write(transcript: Transcript, replaces?: Transcript): Promise<void> {
    const { clip } = transcript
    if (clipName(clip) !== clip) throw new Error(`Not a clip in the project folder: ${clip}`)
    const text = JSON.stringify(transcript)
    if (!parseTranscript(text)) throw new Error(`The transcript of ${clip} has a value that can't be saved`)
    if (replaces) {
      const current = await this.files.open(pathOf(clip))
      const entry = this.known.get(clip)
      if (entry?.transcript !== replaces || entry.modified !== current?.modified) throw new WriteConflictError(pathOf(clip))
    }
    const modified = await this.files.write(pathOf(clip), text)
    this.known.set(clip, { modified, transcript })
  }
}
