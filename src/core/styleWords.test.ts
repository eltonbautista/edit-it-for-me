import { beatWords, lookWords, paceWord, planWords, soundWords, trendWords } from './styleWords'
import type { StyleBreakdown } from './types'

const profile: StyleBreakdown = {
  source: 'ref.mp4', title: null, duration: 28.4, width: 1080, height: 1920, shots: [2, 3],
  pace: { count: 2, median: 1.6, shortest: 1, longest: 3, trend: 'speeding up' },
  tempo: { bpm: 75.2, onBeat: 0.8 }, sound: { loudness: -14.3 }, look: { brightness: 0.5, motion: 0.02 }, sheet: true,
}

describe('styleWords', () => {
  it('names the pace by the usual shot length', () => {
    expect([paceWord(1.2), paceWord(2), paceWord(4), paceWord(4.5)]).toEqual(['Fast', 'Medium', 'Medium', 'Slow'])
  })

  it('says how the pace changes', () => {
    expect(trendWords('steady')).toBe('steady pace throughout')
    expect(trendWords('slowing down')).toBe('slowing down as it goes')
  })

  it('says whether the cuts follow the beat', () => {
    expect(beatWords({ bpm: 75.2, onBeat: 0.8 })).toBe('75 bpm, cuts land on the beat (80%)')
    expect(beatWords({ bpm: 75, onBeat: 0.1 })).toBe('75 bpm, cuts ignore the beat (10%)')
    expect(beatWords({ bpm: 75, onBeat: null })).toBe('75 bpm')
    expect(beatWords({ bpm: null, onBeat: null })).toBe('No clear beat')
  })

  it('says how loud and how it looks', () => {
    expect(soundWords({ loudness: -14.3 })).toBe('-14 LUFS')
    expect(soundWords({ loudness: null })).toBe('No sound')
    expect(lookWords({ brightness: 0.2, motion: 0.06 })).toBe('Dark, a lot of movement')
    expect(lookWords({ brightness: 0.7, motion: 0.005 })).toBe('Bright, steady shots')
    expect(lookWords({ brightness: 0.5, motion: 0.02 })).toBe('Mid-tone, some movement')
  })

  it('tells what the next render will do', () => {
    expect(planWords(profile, true, true)).toBe(
      'Your next render shapes your cuts to this rhythm (fast, about 1.6 s a shot) and keeps them on the beat. With no cuts.txt it also aims for about 28 s.',
    )
    expect(planWords(profile, true, false)).not.toMatch(/beat/)
    expect(planWords({ ...profile, tempo: { bpm: 75, onBeat: 0.1 } }, true, true)).toMatch(/does not force them onto the beat/)
    expect(planWords(profile, false, true)).toMatch(/Pacing is off/)
  })
})
