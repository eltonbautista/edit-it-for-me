import shared from '../../assets/script/tests/settings_cases.json'
import { DEFAULT_SETTINGS } from '../core/types'
import { parseSettings, parseStatus, parseStyle, parseSummary } from './parse'

describe('parseSummary', () => {
  const clip = {
    file: 'a.mp4', duration: 6, width: 320, height: 240, hdr: false, hasAudio: true, scenes: [3], transcript: [],
  }
  it('reads a valid summary', () => {
    const summary = parseSummary(JSON.stringify({ version: 1, clips: [clip] }))
    expect(summary.clips[0].file).toBe('a.mp4')
  })
  it.each([
    ['broken JSON', '{"version": 1, "clips": ['],
    ['not an object', '[]'],
    ['an unknown version', JSON.stringify({ version: 2, clips: [] })],
    ['clips that are not a list', JSON.stringify({ version: 1, clips: {} })],
    ['a clip without a file name', JSON.stringify({ version: 1, clips: [{ duration: 1 }] })],
  ])('throws for %s', (_name, text) => {
    expect(() => parseSummary(text)).toThrow(/summary\.json/)
  })
})

describe('parseSettings', () => {
  it('reads cut times and a voiceover, and refuses bad ones by name', () => {
    expect(parseSettings('{"cutTimes":[12,21.5],"voiceover":"me.m4a","voiceoverStart":2}')).toEqual({
      ...DEFAULT_SETTINGS, cutTimes: [12, 21.5], voiceover: 'me.m4a', voiceoverStart: 2,
    })
    expect(() => parseSettings('{"cutTimes":"0:12"}')).toThrow(/"cutTimes"/)
    expect(() => parseSettings('{"cutTimes":[1,"x"]}')).toThrow(/"cutTimes"/)
    expect(() => parseSettings('{"voiceoverStart":-1}')).toThrow(/"voiceoverStart"/)
  })

  it('gives each read its own empty cut-times list', () => {
    parseSettings('{}').cutTimes.push(5)
    expect(parseSettings('{}').cutTimes).toEqual([])
  })

  it('fills missing settings from the defaults', () => {
    expect(parseSettings('{"fit":"blur","maxLength":60}')).toEqual({ ...DEFAULT_SETTINGS, fit: 'blur', maxLength: 60 })
  })
  it('accepts null for music and maxLength', () => {
    expect(parseSettings('{"music":null,"maxLength":null}')).toEqual(DEFAULT_SETTINGS)
  })
  it('ignores keys it does not know', () => {
    expect(parseSettings('{"somethingElse":1}')).toEqual(DEFAULT_SETTINGS)
  })
  it.each([
    ['broken JSON', '{"fit":'],
    ['not an object', '"blur"'],
    ['an unknown fit', '{"fit":"stretch"}'],
    ['a number given as text', '{"maxLength":"60"}'],
    ['a boolean given as a number', '{"duck":1}'],
    ['a non-finite number', '{"silenceDb":null}'],
  ])('throws for %s', (_name, text) => {
    expect(() => parseSettings(text)).toThrow(/reel\.settings\.json/)
  })
})

describe('parseSettings: speakers', () => {
  it('works it out unless a number is given', () => {
    expect(parseSettings('{}').speakers).toBeNull()
    expect(parseSettings('{"speakers":null}').speakers).toBeNull()
    expect(parseSettings('{"speakers":3}').speakers).toBe(3)
  })

  it.each(['0', '-1', '2.5', '"2"', 'true'])('refuses %s', (bad) => {
    expect(() => parseSettings(`{"speakers":${bad}}`)).toThrow('"speakers"')
  })
})

describe('parseSettings: shape, size, first cut and language', () => {
  it('reads them', () => {
    const chosen = { aspect: '4:5', resolution: 2160, fps: 24, firstCut: 'highlights', language: 'fr' } as const
    expect(parseSettings(JSON.stringify(chosen))).toEqual({ ...DEFAULT_SETTINGS, ...chosen })
  })

  it.each(['{"aspect":"3:2"}', '{"resolution":480}', '{"resolution":"1080"}', '{"fps":29.97}', '{"firstCut":"all"}', '{"language":5}'])(
    'refuses %s by name',
    (text) => {
      expect(() => parseSettings(text)).toThrow(`"${text.split('"')[1]}"`)
    },
  )
})

describe('parseStatus', () => {
  const status = { state: 'working', message: 'Rendering 3 cuts...', updated: 1700000000000 }

  it('reads what reel.py writes', () => {
    expect(parseStatus(JSON.stringify(status))).toEqual(status)
  })

  it.each([
    ['broken JSON', '{"state":"wor'],
    ['not an object', '[]'],
    ['an unknown state', JSON.stringify({ ...status, state: 'asleep' })],
    ['a missing message', '{"state":"idle","updated":1}'],
    ['a time that is not a number', JSON.stringify({ ...status, updated: 'now' })],
  ])('counts %s as no status', (_name, text) => {
    expect(parseStatus(text)).toBeNull()
  })
})

describe('parseStyle', () => {
  const good = {
    source: 'https://x.y/v', title: 'A reel', duration: 20, width: 1080, height: 1920, shots: [2, 3],
    pace: { count: 2, median: 2.5, shortest: 2, longest: 3, trend: 'speeding up' },
    tempo: { bpm: null, onBeat: null }, sound: { loudness: null }, look: { brightness: 0.4, motion: 0.01 }, sheet: false,
  }

  it('reads a breakdown, including a video with no beat and no sound', () => {
    expect(parseStyle(JSON.stringify(good))).toEqual(good)
  })

  it('reads a failure with its reason', () => {
    expect(parseStyle('{"source":"a.mp4","error":"not in the folder"}')).toEqual({ source: 'a.mp4', error: 'not in the folder' })
  })

  it('refuses a breakdown with a missing or wrong part, naming the file', () => {
    expect(() => parseStyle('{"source":"a"}')).toThrow(/style\.json/)
    expect(() => parseStyle(JSON.stringify({ ...good, pace: { ...good.pace, trend: 'wobbly' } }))).toThrow(/style\.json/)
    expect(() => parseStyle(JSON.stringify({ ...good, shots: [1, 'x'] }))).toThrow(/style\.json/)
    expect(() => parseStyle('nope')).toThrow(/style\.json is not valid JSON/)
  })
})

describe('parseSettings: caption look', () => {
  it('reads style, position and colour', () => {
    const chosen = { captionStyle: 'box', captionPosition: 'top', captionColor: '#00ff9A' } as const
    expect(parseSettings(JSON.stringify(chosen))).toMatchObject(chosen)
  })

  it.each(['{"captionStyle":"neon"}', '{"captionPosition":"left"}', '{"captionColor":"yellow"}', '{"captionColor":"#FFD40"}', '{"captionColor":5}'])(
    'refuses %s',
    (text) => expect(() => parseSettings(text)).toThrow(/invalid value/),
  )
})

describe('parseSettings: Studio Sound', () => {
  it('is off unless the file says otherwise', () => {
    expect(parseSettings('{}').studioSound).toBe(false)
    expect(parseSettings('{"studioSound":true}').studioSound).toBe(true)
  })

  it('refuses anything but true or false', () => {
    expect(() => parseSettings('{"studioSound":"yes"}')).toThrow('"studioSound"')
  })
})

describe('parseSettings: cameras', () => {
  it('has none, and lays them out by itself, unless said', () => {
    expect(parseSettings('{}').angles).toEqual([])
    expect(parseSettings('{}').angleLayout).toBe('auto')
  })

  it('reads the cameras in order, with no speaker as null', () => {
    const text = '{"angles":[{"file":"a.mp4","speaker":"Speaker 1"},{"file":"cams/b.mp4"}],"angleLayout":"corner"}'
    expect(parseSettings(text).angles).toEqual([
      { file: 'a.mp4', speaker: 'Speaker 1' },
      { file: 'cams/b.mp4', speaker: null },
    ])
    expect(parseSettings(text).angleLayout).toBe('corner')
  })

  it.each([
    '{"file":"a.mp4"}',
    '["a.mp4"]',
    '[{}]',
    '[{"file":""}]',
    '[{"file":"a\\u0000.mp4"}]',
    '[{"file":"\\ud800.mp4"}]',
    `[{"file":"${'x'.repeat(501)}"}]`,
    '[{"file":"a.mp4","speaker":2}]',
    '[{"file":"1"},{"file":"2"},{"file":"3"},{"file":"4"},{"file":"5"}]',
    '[{"file":"a.mp4"},{"file":"./a.mp4"}]',
  ])('refuses %s', (angles) => {
    expect(() => parseSettings(`{"angles":${angles}}`)).toThrow('"angles"')
  })

  it('refuses a layout there is none of', () => {
    expect(() => parseSettings('{"angleLayout":"grid"}')).toThrow('"angleLayout"')
  })
})

describe('parseSettings: background', () => {
  it.each([null, 'blur', '#20c040', 'room.jpg', 'sets/The Room.PNG'])('reads %s', (background) => {
    expect(parseSettings(JSON.stringify({ background })).background).toBe(background)
  })

  it.each(['', '#123', 'red', 'movie.mp4', 'a\u0000.png', '.png', 5, true])('refuses %s', (background) => {
    expect(() => parseSettings(JSON.stringify({ background }))).toThrow(/"background"/)
  })
})

describe('parseSummary: a clip without its lists', () => {
  it('gives it empty ones, so the notes have something to read', () => {
    const summary = parseSummary('{"version":1,"clips":[{"file":"a.mp4"},{"file":"b.mp4","transcript":[null],"scenes":"x"}]}')
    expect(summary.clips.map((clip) => [clip.transcript, clip.scenes])).toEqual([[[], []], [[], []]])
  })
})

describe('parseSettings: as reel.py does', () => {
  it.each(shared.cases)('$settings', ({ settings, ok }) => {
    if (ok) expect(() => parseSettings(settings)).not.toThrow()
    else expect(() => parseSettings(settings)).toThrow(/reel\.settings\.json/)
  })
})
