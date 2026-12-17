export interface CommandOptions {
  /** Where reel.py is, as the shell should see it. Default "reel.py" (run from its folder). */
  script?: string
  /** Project folder as the shell should see it. Default "." */
  folder?: string
  /**
   * `folder` is only the folder's name (all a browser can know). Have the shell look it up under the home folder
   * and use whatever it finds. Ignored when `folder` is already a path (has a "/") or is ".".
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

/** Looks for the folder by name, skipping places that are huge or never hold clips. */
function findFolder(name: string): string {
  return `F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git \\) -prune -o -type d -name ${shellQuote(name)} -print 2>/dev/null | head -1)`
}

/**
 * The command that makes the reel. It has no options of its own: reel.py reads reel.settings.json (which the
 * app writes), cuts.txt and narration.txt from the folder, so changing anything in the app changes the next render.
 */
export function buildCommand(options: CommandOptions = {}): string {
  const folder = options.folder ?? '.'
  const finding = options.findByName === true && folder !== '.' && !folder.includes('/')
  const parts = ['python3', shellQuote(options.script ?? 'reel.py'), finding ? '"$F"' : shellQuote(folder)]
  if (options.watch) parts.push('--watch')
  const run = parts.join(' ')
  if (!finding) return run
  return `${findFolder(folder)}; if [ -n "$F" ]; then ${run}; else echo ${shellQuote(`Folder ${folder} not found under your home folder`)}; fi`
}
