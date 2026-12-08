import { buildCommand } from './command'

describe('buildCommand', () => {
  it('is just the script and the folder: every option is read from the folder', () => {
    expect(buildCommand()).toBe('python3 reel.py .')
    expect(buildCommand({ folder: '/trip' })).toBe('python3 reel.py /trip')
  })

  it('can keep running and render again on every change', () => {
    expect(buildCommand({ folder: '/trip', watch: true })).toBe('python3 reel.py /trip --watch')
  })

  it('single-quotes a folder with spaces and escapes single quotes inside it', () => {
    expect(buildCommand({ folder: '/my trip' })).toBe("python3 reel.py '/my trip'")
    expect(buildCommand({ folder: "it's" })).toContain("'it'\\''s'")
  })

  it('uses the script path when one is given, quoting it if it needs it', () => {
    expect(buildCommand({ script: 'assets/script/reel.py' })).toBe('python3 assets/script/reel.py .')
    expect(buildCommand({ script: '/My Tools/reel.py' })).toMatch(/^python3 '\/My Tools\/reel\.py' /)
  })

  it('leaves a leading ~/ bare so the shell expands it to the home folder', () => {
    expect(buildCommand({ folder: '~/Downloads/coco-boat' })).toBe('python3 reel.py ~/Downloads/coco-boat')
  })

  it('still quotes a ~/ path that has spaces (the shell then cannot expand ~, so the app says so)', () => {
    expect(buildCommand({ folder: '~/My Clips' })).toContain("'~/My Clips'")
  })
})

describe('buildCommand: the shell finds the folder by name', () => {
  const FIND = (name: string) =>
    `F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git \\) -prune -o -type d -name ${name} -print 2>/dev/null | head -1); `

  it('looks the folder up under the home folder, uses it, and says so when it is not found', () => {
    expect(buildCommand({ folder: 'coco-boat', findByName: true })).toBe(
      FIND('coco-boat') +
        'if [ -n "$F" ]; then python3 reel.py "$F"; ' +
        "else echo 'Folder coco-boat not found under your home folder'; fi",
    )
  })

  it('keeps --watch and the script path inside the lookup', () => {
    expect(buildCommand({ folder: 'trip', findByName: true, script: '/repo/reel.py', watch: true })).toContain(
      'if [ -n "$F" ]; then python3 /repo/reel.py "$F" --watch;',
    )
  })

  it('quotes a folder name with spaces for find', () => {
    expect(buildCommand({ folder: 'my clips', findByName: true })).toContain("-name 'my clips' -print")
  })

  it('is ignored when the folder is already a path, or is the current folder', () => {
    expect(buildCommand({ folder: '/clips/a', findByName: true })).toBe('python3 reel.py /clips/a')
    expect(buildCommand({ folder: '~/clips', findByName: true })).not.toContain('find')
    expect(buildCommand({ findByName: true })).toBe('python3 reel.py .')
  })
})
