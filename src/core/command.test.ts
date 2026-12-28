import { buildCommand } from './command'

/** The command for paths that have one. */
const command = (options: Parameters<typeof buildCommand>[0] = {}) => buildCommand(options) ?? ''

describe('buildCommand', () => {
  it('is just the script and the folder: every option is read from the folder', () => {
    expect(command()).toBe('python3 reel.py .')
    expect(command({ folder: '/trip' })).toBe('python3 reel.py /trip')
  })

  it('can keep running and render again on every change', () => {
    expect(command({ folder: '/trip', watch: true })).toBe('python3 reel.py /trip --watch')
  })

  it('single-quotes a folder with spaces and escapes single quotes inside it', () => {
    expect(command({ folder: '/my trip' })).toBe("python3 reel.py '/my trip'")
    expect(command({ folder: "it's" })).toContain("'it'\\''s'")
  })

  it('uses the script path when one is given, quoting it if it needs it', () => {
    expect(command({ script: 'assets/script/reel.py' })).toBe('python3 assets/script/reel.py .')
    expect(command({ script: '/My Tools/reel.py' })).toMatch(/^python3 '\/My Tools\/reel\.py' /)
  })

  it('leaves a leading ~/ bare so the shell expands it to the home folder', () => {
    expect(command({ folder: '~/Downloads/coco-boat' })).toBe('python3 reel.py ~/Downloads/coco-boat')
  })

  it('still quotes a ~/ path that has spaces (the shell then cannot expand ~, so the app says so)', () => {
    expect(command({ folder: '~/My Clips' })).toContain("'~/My Clips'")
  })
})

describe('buildCommand: a name that could run a command of its own', () => {
  // Ctrl+C and a newline would end the line being typed and run what follows as soon as it is pasted
  it.each(['a\x03\ntouch canary', 'a\nb', 'a\tb', 'a\x1b[201~b', 'a\x7fb', 'a\u009bb'])('gives none for %j', (name) => {
    expect(buildCommand({ folder: name, findByName: true })).toBeNull()
    expect(buildCommand({ folder: `/trips/${name}` })).toBeNull()
    expect(buildCommand({ folder: 'trip', script: `/${name}/reel.py` })).toBeNull()
  })
})

describe('buildCommand: the shell finds the folder by name', () => {
  const FIND = (name: string) =>
    `F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git -o -name .Trash -o -name .reel-cache \\) -prune -o -type d -name ${name} -print 2>/dev/null); `

  it('looks the folder up under the home folder and uses it only when there is exactly one', () => {
    expect(command({ folder: 'coco-boat', findByName: true })).toBe(
      FIND('coco-boat') +
        `case "$F" in '') printf '%s\\n' 'Folder coco-boat not found under your home folder';; ` +
        `*$'\\n'*) printf '%s\\n' 'More than one folder is named coco-boat. Paste the one you want into "Folder path (optional)" in the app:' "$F";; ` +
        '*) python3 reel.py "$F";; esac',
    )
  })

  it('has find take the name as it is written, not as a pattern', () => {
    expect(command({ folder: '*', findByName: true })).toContain("-name '\\*' -print")
    expect(command({ folder: 'a[1]?', findByName: true })).toContain("-name 'a\\[1\\]\\?' -print")
    expect(command({ folder: 'a\\b', findByName: true })).toContain("-name 'a\\\\b' -print")
  })

  it('keeps --watch and the script path inside the lookup', () => {
    expect(command({ folder: 'trip', findByName: true, script: '/repo/reel.py', watch: true })).toContain(
      '*) python3 /repo/reel.py "$F" --watch;; esac',
    )
  })

  it('quotes a folder name with spaces for find', () => {
    expect(command({ folder: 'my clips', findByName: true })).toContain("-name 'my clips' -print")
  })

  it('is ignored when the folder is already a path, or is the current folder', () => {
    expect(command({ folder: '/clips/a', findByName: true })).toBe('python3 reel.py /clips/a')
    expect(command({ folder: '~/clips', findByName: true })).not.toContain('find')
    expect(command({ findByName: true })).toBe('python3 reel.py .')
  })
})
