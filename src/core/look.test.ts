import cases from '../../assets/script/tests/look_cases.json'
import { hasLook, withLook } from './look'
import { DEFAULT_SETTINGS } from './types'
import type { ReelSettings } from './types'

/** look_cases.json is shared with test_settings.py: the app's buttons and `reel.py --look` set the same options. */
describe('a creator look', () => {
  it.each(cases)('sets several options at once: $name', ({ look, settings, set }) => {
    const before = { ...DEFAULT_SETTINGS, ...settings } as ReelSettings
    const got = withLook(before, look as 'above' | 'behind')
    expect(got).toEqual({ ...before, ...set })
  })

  it('is on while nothing it sets was changed since, whatever the opening title says', () => {
    const on = withLook(DEFAULT_SETTINGS, 'above')
    expect(hasLook(on, 'above')).toBe(true)
    expect(hasLook({ ...on, hook: 'Watch this', music: 'song.mp3' }, 'above')).toBe(true)
    expect(hasLook(on, 'behind')).toBe(false)
    expect(hasLook({ ...on, captions: false }, 'above')).toBe(false)
    expect(hasLook({ ...on, hook: null }, 'above')).toBe(false)
    expect(hasLook(DEFAULT_SETTINGS, 'above')).toBe(false)
  })
})
