import { buildCommand } from './command'
import { DEFAULT_SETTINGS } from './types'

describe('buildCommand', () => {
  it('builds the plain command for default settings', () => {
    expect(buildCommand(DEFAULT_SETTINGS)).toBe('python3 reel_maker.py . -o reel.mp4 --cuts cuts.txt')
  })

  it('adds every option, in a fixed order, and points all paths into the folder', () => {
    const cmd = buildCommand(
      {
        fit: 'blur',
        removeSilence: true,
        silenceDb: -30,
        minSilence: 1,
        music: 'song.mp3',
        musicVolume: 0.2,
        duck: false,
        normalize: false,
        maxLength: 60,
      },
      { folder: '/trip' },
    )
    expect(cmd).toBe(
      'python3 reel_maker.py /trip -o /trip/reel.mp4 --cuts /trip/cuts.txt --fit blur ' +
        '--remove-silence --silence-db -30 --min-silence 1 ' +
        '--music /trip/song.mp3 --music-volume 0.2 --no-duck --no-normalize --max-length 60',
    )
  })

  it('only mentions silence flags when removeSilence is on', () => {
    const cmd = buildCommand({ ...DEFAULT_SETTINGS, silenceDb: -30, minSilence: 1 })
    expect(cmd).not.toContain('silence')
  })

  it('only mentions music volume and ducking when there is music', () => {
    const cmd = buildCommand({ ...DEFAULT_SETTINGS, duck: false, musicVolume: 0.5 })
    expect(cmd).not.toContain('--no-duck')
    expect(cmd).not.toContain('--music-volume')
    expect(buildCommand({ ...DEFAULT_SETTINGS, music: 'a.mp3' })).toContain('--music-volume 0.15')
  })

  it('single-quotes paths with spaces', () => {
    expect(buildCommand({ ...DEFAULT_SETTINGS, music: 'my song.mp3' }, { folder: '/my trip' })).toBe(
      "python3 reel_maker.py '/my trip' -o '/my trip/reel.mp4' --cuts '/my trip/cuts.txt' " +
        "--music '/my trip/my song.mp3' --music-volume 0.15",
    )
  })

  it('escapes single quotes inside quoted paths', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: "it's" })).toContain("'it'\\''s'")
  })
})

describe('buildCommand: where the script and folder live', () => {
  it('uses the script path when one is given, quoting it if it needs it', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { script: 'assets/script/reel_maker.py' })).toBe(
      'python3 assets/script/reel_maker.py . -o reel.mp4 --cuts cuts.txt',
    )
    expect(buildCommand(DEFAULT_SETTINGS, { script: '/My Tools/reel_maker.py' })).toMatch(/^python3 '\/My Tools\/reel_maker\.py' /)
  })

  it('leaves a leading ~/ bare so the shell expands it to the home folder', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: '~/Downloads/coco-boat' })).toBe(
      'python3 reel_maker.py ~/Downloads/coco-boat -o ~/Downloads/coco-boat/reel.mp4 --cuts ~/Downloads/coco-boat/cuts.txt',
    )
  })

  it('still quotes a ~/ path that has spaces (the shell then cannot expand ~, so the app says so)', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: '~/My Clips' })).toContain("'~/My Clips'")
  })
})

describe('buildCommand: the shell finds the folder by name', () => {
  const FIND = (name: string) =>
    `F=$(find ~ -maxdepth 6 \\( -name Library -o -name node_modules -o -name .git \\) -prune -o -type d -name ${name} -print 2>/dev/null | head -1); `

  it('looks the folder up under the home folder, uses it for every path, and says so when it is not found', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: 'coco-boat', findByName: true })).toBe(
      FIND('coco-boat') +
        'if [ -n "$F" ]; then python3 reel_maker.py "$F" -o "$F/reel.mp4" --cuts "$F/cuts.txt"; ' +
        "else echo 'Folder coco-boat not found under your home folder'; fi",
    )
  })

  it('keeps every option, and puts the music file inside the found folder', () => {
    const cmd = buildCommand({ ...DEFAULT_SETTINGS, fit: 'blur', music: 'song.mp3', maxLength: 60 }, { folder: 'trip', findByName: true, script: '/repo/reel_maker.py' })
    expect(cmd).toContain('python3 /repo/reel_maker.py "$F" -o "$F/reel.mp4" --cuts "$F/cuts.txt" --fit blur --music "$F/song.mp3" --music-volume 0.15 --max-length 60;')
  })

  it('quotes a folder name with spaces for find, and escapes characters special inside double quotes', () => {
    const cmd = buildCommand({ ...DEFAULT_SETTINGS, music: 'my "best" $song.mp3' }, { folder: 'my clips', findByName: true })
    expect(cmd).toContain("-name 'my clips' -print")
    expect(cmd).toContain('--music "$F/my \\"best\\" \\$song.mp3"')
  })

  it('is ignored when the folder is already a path', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: '/clips/a', findByName: true })).toBe(
      'python3 reel_maker.py /clips/a -o /clips/a/reel.mp4 --cuts /clips/a/cuts.txt',
    )
    expect(buildCommand(DEFAULT_SETTINGS, { folder: '~/clips', findByName: true })).not.toContain('find')
  })

  it('is ignored for the current folder', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { findByName: true })).toBe('python3 reel_maker.py . -o reel.mp4 --cuts cuts.txt')
  })
})
