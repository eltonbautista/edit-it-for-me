import { lookup } from './lookup'

/**
 * A clip's path from the project folder, however cuts.txt wrote it ("./a.mp4" and "a.mp4" are one clip). It names
 * the clip's transcript, so it must agree with clip_name in assets/script/transcribe.py. null when it is not a file in
 * the folder: it leads out of it, or is a full path (the browser does not tell the app where the folder is).
 */
export function clipName(file: string): string | null {
  let name = names.get(file)
  if (name === undefined) names.set(file, (name = split(file)))
  return name
}

/** Kept by how the file is written: playback and every edit ask for the same few names thousands of times. */
const names = new Map<string, string | null>()

function split(file: string): string | null {
  if (file.startsWith('/')) return null
  const parts: string[] = []
  for (const part of file.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return null
  }
  return parts.length > 0 ? parts.join('/') : null
}

/** What a clip is compared and looked up by, everywhere: a file outside the folder has no name but its own. */
export const nameOf = (file: string) => clipName(file) ?? file

/** A clip's length from seconds by clip name, however `file` is written. */
export const durationOf = (durations: Record<string, number>, file: string) => lookup(durations, nameOf(file))
