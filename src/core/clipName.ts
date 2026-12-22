/**
 * A clip's path from the project folder, however cuts.txt wrote it ("./a.mp4" and "a.mp4" are one clip). It names
 * the clip's transcript, so it must agree with clip_name in assets/script/transcribe.py. null when it is not a file in
 * the folder: it leads out of it, or is a full path (the browser does not tell the app where the folder is).
 */
export function clipName(file: string): string | null {
  if (file.startsWith('/')) return null
  const parts: string[] = []
  for (const part of file.split('/')) {
    if (part === '' || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.pop() === undefined) return null
  }
  return parts.length > 0 ? parts.join('/') : null
}
