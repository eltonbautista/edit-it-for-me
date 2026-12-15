import { DEFAULT_SETTINGS } from '../core/types'
import type { ReelSettings, Summary } from '../core/types'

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
  maxLength: (v) => v === null || isNumber(v),
  captions: isBoolean,
  beatSync: isBoolean,
  reframe: isBoolean,
  musicStart: isNumber,
  voice: (v) => v === null || typeof v === 'string',
  cutTimes: (v) => Array.isArray(v) && v.every((x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0),
  voiceover: (v) => v === null || typeof v === 'string',
  voiceoverStart: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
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
