import { DEFAULT_SETTINGS } from '../core/types'
import type { ReelSettings, RenderStatus, StyleBreakdown, StyleProfile, Summary, Transcript, Word } from '../core/types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${file} is not valid JSON`)
  }
}

/** Reads summary.json (written by summarize.py). Throws an Error naming the file when it is not a valid summary. */
export function parseSummary(text: string): Summary {
  const data = parseJson(text, 'summary.json')
  const valid =
    isRecord(data) &&
    data.version === 1 &&
    Array.isArray(data.clips) &&
    data.clips.every((clip) => isRecord(clip) && typeof clip.file === 'string')
  if (!valid) throw new Error('summary.json is not a valid summary (expected version 1 with a list of clips)')
  return data as unknown as Summary
}

const isBoolean = (v: unknown) => typeof v === 'boolean'
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

const VALIDATORS: Record<keyof ReelSettings, (value: unknown) => boolean> = {
  fit: (v) => v === 'crop' || v === 'blur',
  removeSilence: isBoolean,
  silenceDb: isNumber,
  minSilence: isNumber,
  music: (v) => v === null || typeof v === 'string',
  musicVolume: isNumber,
  duck: isBoolean,
  normalize: isBoolean,
  studioSound: isBoolean,
  maxLength: (v) => v === null || isNumber(v),
  captions: isBoolean,
  captionStyle: (v) => v === 'outline' || v === 'box' || v === 'highlight',
  captionPosition: (v) => v === 'bottom' || v === 'middle' || v === 'top',
  captionColor: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  beatSync: isBoolean,
  reframe: isBoolean,
  musicStart: isNumber,
  voice: (v) => v === null || typeof v === 'string',
  cutTimes: (v) => Array.isArray(v) && v.every((x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0),
  voiceover: (v) => v === null || typeof v === 'string',
  voiceoverStart: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  reference: (v) => v === null || typeof v === 'string',
  matchPacing: isBoolean,
  aspect: (v) => v === '9:16' || v === '16:9' || v === '1:1' || v === '4:5',
  resolution: (v) => v === 720 || v === 1080 || v === 2160,
  fps: (v) => v === 24 || v === 25 || v === 30 || v === 60,
  firstCut: (v) => v === 'everything' || v === 'highlights',
  language: (v) => v === null || typeof v === 'string',
  speakers: (v) => v === null || (Number.isInteger(v) && (v as number) >= 1),
}

/**
 * Reads reel.settings.json: known keys only, merged over DEFAULT_SETTINGS (so a partly filled file is fine).
 * Throws an Error naming the file for broken JSON or a value of the wrong type.
 */
export function parseSettings(text: string): ReelSettings {
  const data = parseJson(text, 'reel.settings.json')
  if (!isRecord(data)) throw new Error('reel.settings.json must contain a JSON object')
  const settings: Record<string, unknown> = { ...DEFAULT_SETTINGS, cutTimes: [] } // a fresh array: callers may push to it
  for (const key of Object.keys(VALIDATORS) as (keyof ReelSettings)[]) {
    if (!(key in data)) continue
    if (!VALIDATORS[key](data[key])) throw new Error(`reel.settings.json: "${key}" has an invalid value`)
    settings[key] = data[key]
  }
  return settings as unknown as ReelSettings
}

/** Reads status.json (written by reel.py). Never throws: a file that cannot be read counts as no status (null). */
export function parseStatus(text: string): RenderStatus | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  const ok =
    isRecord(data) &&
    (data.state === 'working' || data.state === 'idle' || data.state === 'failed') &&
    typeof data.message === 'string' &&
    isNumber(data.updated)
  return ok ? (data as unknown as RenderStatus) : null
}

const isNumberOrNull = (v: unknown) => v === null || isNumber(v)

/**
 * Reads style.json (written by style.py). Throws an Error naming the file when it is not valid.
 * A file with an "error" is a StyleFailure: the reference could not be had, and the message says why.
 */
export function parseStyle(text: string): StyleProfile {
  const data = parseJson(text, 'style.json')
  if (!isRecord(data) || typeof data.source !== 'string') throw new Error('style.json is not a reference breakdown')
  if (typeof data.error === 'string') return { source: data.source, error: data.error }
  const { pace, tempo, sound, look } = data
  const ok =
    isNumber(data.duration) && isNumber(data.width) && isNumber(data.height) &&
    Array.isArray(data.shots) && data.shots.every((s: unknown) => isNumber(s)) &&
    isRecord(pace) && isNumber(pace.count) && isNumber(pace.median) && isNumber(pace.shortest) && isNumber(pace.longest) &&
    (pace.trend === 'steady' || pace.trend === 'speeding up' || pace.trend === 'slowing down') &&
    isRecord(tempo) && isNumberOrNull(tempo.bpm) && isNumberOrNull(tempo.onBeat) &&
    isRecord(sound) && isNumberOrNull(sound.loudness) &&
    isRecord(look) && isNumber(look.brightness) && isNumber(look.motion)
  if (!ok) throw new Error('style.json is not a reference breakdown')
  return {
    source: data.source,
    title: typeof data.title === 'string' ? data.title : null,
    duration: data.duration as number, width: data.width as number, height: data.height as number,
    shots: data.shots as number[],
    pace: pace as unknown as StyleBreakdown['pace'],
    tempo: tempo as unknown as StyleBreakdown['tempo'],
    sound: sound as unknown as StyleBreakdown['sound'],
    look: look as unknown as StyleBreakdown['look'],
    sheet: data.sheet === true,
  }
}

/** A number both sides can work with: the same bound as is_number in settings.py. */
const isUsableNumber = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) < 1e12
const isTextOrNull = (v: unknown) => v === null || typeof v === 'string'

function isWord(value: unknown): value is Word {
  return (
    isRecord(value) && typeof value.text === 'string' && isTextOrNull(value.speaker) &&
    isUsableNumber(value.start) && isUsableNumber(value.end) && value.start <= value.end
  )
}

/**
 * Reads a transcript file, or null when it is not one. It is at least as strict as transcribe.py, which stops the
 * render on a transcript it can't read, so anything that passes here is safe to write back.
 */
export function parseTranscript(text: string): Transcript | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  const ok =
    isRecord(data) && data.version === 1 && typeof data.clip === 'string' && Number.isSafeInteger(data.size) &&
    isTextOrNull(data.language) && Array.isArray(data.words) && data.words.every(isWord) &&
    Array.isArray(data.peaks) && data.peaks.every(isUsableNumber)
  return ok ? (data as unknown as Transcript) : null
}
