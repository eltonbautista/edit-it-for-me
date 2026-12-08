import type { ReelSettings } from './types'

export interface CommandOptions {
  /** Project folder as the shell should see it. Default "." */
  folder?: string
  output?: string
  cuts?: string
}

/** Leaves safe paths bare, otherwise wraps them in single quotes (escaping any single quote inside). */
function shellQuote(text: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`
}

/** reel_maker.py resolves --cuts, -o and --music from where it is run, so they all get the folder prefix. */
function inFolder(folder: string, name: string): string {
  return folder === '.' ? name : `${folder.replace(/\/$/, '')}/${name}`
}

/** The reel_maker.py command that renders this project with these settings. */
export function buildCommand(settings: ReelSettings, options: CommandOptions = {}): string {
  const folder = options.folder ?? '.'
  const parts = [
    'python',
    'reel_maker.py',
    shellQuote(folder),
    '-o',
    shellQuote(inFolder(folder, options.output ?? 'reel.mp4')),
    '--cuts',
    shellQuote(inFolder(folder, options.cuts ?? 'cuts.txt')),
  ]
  if (settings.fit !== 'crop') parts.push('--fit', settings.fit)
  if (settings.removeSilence) {
    parts.push('--remove-silence', '--silence-db', String(settings.silenceDb), '--min-silence', String(settings.minSilence))
  }
  if (settings.music) {
    parts.push('--music', shellQuote(inFolder(folder, settings.music)), '--music-volume', String(settings.musicVolume))
    if (!settings.duck) parts.push('--no-duck')
  }
  if (!settings.normalize) parts.push('--no-normalize')
  if (settings.maxLength !== null) parts.push('--max-length', String(settings.maxLength))
  return parts.join(' ')
}
