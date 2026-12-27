import type { ReelSettings } from './types'

export interface CommandOptions {
  /** Where reel_maker.py is, as the shell should see it. Default "reel_maker.py" (run from its folder). */
  script?: string
  /** Project folder as the shell should see it. Default "." */
  folder?: string
  output?: string
  cuts?: string
  /**
   * `folder` is only the folder's name (all a browser can know). Have the shell look it up under the home folder
   * and use whatever it finds. Ignored when `folder` is already a path (has a "/") or is ".".
   */
  findByName?: boolean
}

/**
 * Leaves safe paths bare, otherwise wraps them in single quotes (escaping any single quote inside).
 * A leading "~/" stays bare too, because the shell only expands ~ outside quotes.
 */
function shellQuote(text: string): string {
  const safe = /^[A-Za-z0-9_@%+=:,./-]+$/
  if (safe.test(text) || (text.startsWith('~/') && safe.test(text.slice(2)))) return text
  return `'${text.replace(/'/g, "'\\''")}'`
}

/** Text placed inside double quotes: the characters the shell still treats specially there get a backslash. */
function doubleQuoteEscape(text: string): string {
  return text.replace(/[\\"$`]/g, '\\$&')
}

/** reel_maker.py resolves --cuts, -o and --music from where it is run, so they all get the folder prefix. */
function inFolder(folder: string, name: string): string {
  return folder === '.' ? name : `${folder.replace(/\/$/, '')}/${name}`
}

/** Looks for the folder by name, skipping places that are huge or never hold clips. */
function findFolder(name: string): string {
  return `F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git \\) -prune -o -type d -name ${shellQuote(name)} -print 2>/dev/null | head -1)`
}

/** The reel_maker.py command that renders this project with these settings. */
export function buildCommand(settings: ReelSettings, options: CommandOptions = {}): string {
  const folder = options.folder ?? '.'
  const finding = options.findByName === true && folder !== '.' && !folder.includes('/')
  // Where each path points: into the folder found by the shell ("$F"), or into the folder as given.
  const dir = finding ? '"$F"' : shellQuote(folder)
  const at = (name: string) => (finding ? `"$F/${doubleQuoteEscape(name)}"` : shellQuote(inFolder(folder, name)))

  const parts = [
    'python3',
    shellQuote(options.script ?? 'reel_maker.py'),
    dir,
    '-o',
    at(options.output ?? 'reel.mp4'),
    '--cuts',
    at(options.cuts ?? 'cuts.txt'),
  ]
  if (settings.fit !== 'crop') parts.push('--fit', settings.fit)
  if (settings.removeSilence) {
    parts.push('--remove-silence', '--silence-db', String(settings.silenceDb), '--min-silence', String(settings.minSilence))
  }
  if (settings.music) {
    parts.push('--music', at(settings.music), '--music-volume', String(settings.musicVolume))
    if (!settings.duck) parts.push('--no-duck')
  }
  if (!settings.normalize) parts.push('--no-normalize')
  if (settings.maxLength !== null) parts.push('--max-length', String(settings.maxLength))
  const run = parts.join(' ')
  if (!finding) return run
  return `${findFolder(folder)}; if [ -n "$F" ]; then ${run}; else echo ${shellQuote(`Folder ${folder} not found under your home folder`)}; fi`
}
