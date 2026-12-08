import { buildCommand } from './command'
import { DEFAULT_SETTINGS } from './types'

describe('buildCommand', () => {
  it('builds the plain command for default settings', () => {
    expect(buildCommand(DEFAULT_SETTINGS)).toBe('python reel_maker.py . -o reel.mp4 --cuts cuts.txt')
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
      'python reel_maker.py /trip -o /trip/reel.mp4 --cuts /trip/cuts.txt --fit blur ' +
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
      "python reel_maker.py '/my trip' -o '/my trip/reel.mp4' --cuts '/my trip/cuts.txt' " +
        "--music '/my trip/my song.mp3' --music-volume 0.15",
    )
  })

  it('escapes single quotes inside quoted paths', () => {
    expect(buildCommand(DEFAULT_SETTINGS, { folder: "it's" })).toContain("'it'\\''s'")
  })
})
