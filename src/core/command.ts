interface CommandOptions {
  /** Where reel.py is, as the shell should see it. Default "reel.py" (run from its folder). */
  script?: string
  /** Project folder as the shell should see it. Default "." */
  folder?: string
  /**
   * `folder` is only the folder's name (all a browser can know). Have the shell look it up under the home folder
   * and use the one folder it finds. Ignored when `folder` is already a path (has a "/") or is ".".
   */
  findByName?: boolean
  /** Keep running and render again whenever cuts.txt, the options, narration.txt or the clips change. */
  watch?: boolean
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

/**
 * Characters that are not typed: pasted into a terminal, one can end the line and run what follows it, however the
 * text is quoted. A folder someone sends can have them in its name.
 */
const CONTROL = /\p{Cc}/u

/**
 * Looks for the folder by name, skipping places that are huge or never hold clips, and runs `run` on "$F" only when
 * there is exactly one. find takes -name as a pattern, so its wildcards are escaped.
 */
function findAndRun(name: string, run: string): string {
  const skip = ['Library', 'node_modules', '.git', '.Trash', '.reel-cache'].map((each) => `-name ${each}`).join(' -o ')
  const pattern = shellQuote(name.replace(/[*?[\]\\]/g, '\\$&'))
  const say = (text: string) => `printf '%s\\n' ${shellQuote(text)}`
  return (
    `F=$(find ~ -maxdepth 6 \\( ${skip} \\) -prune -o -type d -name ${pattern} -print 2>/dev/null); ` +
    `case "$F" in '') ${say(`Folder ${name} not found under your home folder`)};; ` +
    // $F has a line for each folder found
    `*$'\\n'*) ${say(`More than one folder is named ${name}. Paste the one you want into "Folder path (optional)" in the app:`)} "$F";; ` +
    `*) ${run};; esac`
  )
}

/**
 * The command that makes the reel. It has no options of its own: reel.py reads reel.settings.json (which the
 * app writes), cuts.txt and narration.txt from the folder, so changing anything in the app changes the next render.
 * null when the folder or the script's path has control characters: there is no safe command to copy then.
 */
export function buildCommand(options: CommandOptions = {}): string | null {
  const folder = options.folder ?? '.'
  const script = options.script ?? 'reel.py'
  if (CONTROL.test(folder) || CONTROL.test(script)) return null
  const finding = options.findByName === true && folder !== '.' && !folder.includes('/')
  const parts = ['python3', shellQuote(script), finding ? '"$F"' : shellQuote(folder)]
  if (options.watch) parts.push('--watch')
  const run = parts.join(' ')
  return finding ? findAndRun(folder, run) : run
}
