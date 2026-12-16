import type { StyleBreakdown } from './types'

/** Plain words for a reference's numbers, so the panel never shows a bare "0.37". */

export function paceWord(median: number): string {
  return median < 2 ? 'Fast' : median <= 4 ? 'Medium' : 'Slow'
}

export function trendWords(trend: StyleBreakdown['pace']['trend']): string {
  return trend === 'steady' ? 'steady pace throughout' : `${trend} as it goes`
}

export function beatWords(tempo: StyleBreakdown['tempo']): string {
  if (tempo.bpm === null) return 'No clear beat'
  if (tempo.onBeat === null) return `${Math.round(tempo.bpm)} bpm`
  const share = Math.round(tempo.onBeat * 100)
  return `${Math.round(tempo.bpm)} bpm, ${tempo.onBeat >= 0.5 ? 'cuts land on the beat' : 'cuts ignore the beat'} (${share}%)`
}

export function soundWords(sound: StyleBreakdown['sound']): string {
  return sound.loudness === null ? 'No sound' : `${Math.round(sound.loudness)} LUFS`
}

export function lookWords(look: StyleBreakdown['look']): string {
  const light = look.brightness < 0.3 ? 'Dark' : look.brightness > 0.6 ? 'Bright' : 'Mid-tone'
  const motion = look.motion > 0.04 ? 'a lot of movement' : look.motion < 0.012 ? 'steady shots' : 'some movement'
  return `${light}, ${motion}`
}

/** What the next render will do with this reference, given the options. Said in the second person, in one sentence. */
export function planWords(profile: StyleBreakdown, matchPacing: boolean, hasMusic: boolean): string {
  if (!matchPacing) return 'Pacing is off, so the reference is only shown here. Turn on "Match its pacing" to use it.'
  const parts = [`Your next render shapes your cuts to this rhythm (${paceWord(profile.pace.median).toLowerCase()}, about ${profile.pace.median.toFixed(1)} s a shot)`]
  if (profile.tempo.onBeat !== null && hasMusic) {
    parts.push(profile.tempo.onBeat >= 0.5 ? 'and keeps them on the beat' : 'and does not force them onto the beat')
  }
  return parts.join(' ') + '. With no cuts.txt it also aims for about ' + `${Math.round(profile.duration)} s.`
}
