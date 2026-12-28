import { clipName, nameOf } from '../core/clipName'
import { CARD_CHARS, CARD_LINES, CARD_LOOKS } from '../core/cards'
import { isPicture, MAX_LAYERS, PLACEMENTS, SPOTS, TITLE_CHARS } from '../core/layers'
import { DEFAULT_SETTINGS } from '../core/types'
import { VIDEO_EXTENSIONS } from './ProjectStore'
import type { Layer, ReelSettings, RenderStatus, StyleBreakdown, StyleProfile, Summary, TitleLayer, Transcript, Word } from '../core/types'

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

const isBoolean = (v: unknown) => typeof v === 'boolean'
const isNumber = (v: unknown) => typeof v === 'number' && Number.isFinite(v)

/** A number both sides can work with: the same bound as is_number in settings.py. */
const isUsableNumber = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) < 1e12

/** Reads summary.json (written by summarize.py). Throws an Error naming the file when it is not a valid summary. */
export function parseSummary(text: string): Summary {
  const data = parseJson(text, 'summary.json')
  const valid =
    isRecord(data) &&
    data.version === 1 &&
    Array.isArray(data.clips) &&
    data.clips.every((clip) => isRecord(clip) && typeof clip.file === 'string')
  if (!valid) throw new Error('summary.json is not a valid summary (expected version 1 with a list of clips)')
  // the notes draw both lists, so a clip without one has an empty one
  const { clips } = data as unknown as Summary
  return { ...(data as unknown as Summary), clips: clips.map((clip) => ({
    ...clip,
    transcript: Array.isArray(clip.transcript) ? clip.transcript.filter((line) => isRecord(line) && isNumber(line.start)) : [],
    scenes: Array.isArray(clip.scenes) ? clip.scenes.filter(isNumber) as number[] : [],
  })) }
}

const MAX_ANGLES = 4

/** A language as Whisper knows it, such as "en", or nothing. The same rule as settings.py. */
export const LANGUAGE_CODE = /^\s*([a-z]{2,3})?\s*$/i

/** Cameras, each file once. _angles in assets/script/settings.py refuses the same ones. */
function isAngles(v: unknown): boolean {
  if (!Array.isArray(v) || v.length > MAX_ANGLES) return false
  const ok = v.every(
    (a: unknown) =>
      isRecord(a) && hasText(a.file, 500) && !/\0|\p{Surrogate}/u.test(a.file as string) &&
      (a.speaker === undefined || isTextOrNull(a.speaker)),
  )
  return ok && new Set((v as { file: string }[]).map((a) => nameOf(a.file))).size === v.length
}

/** _background in assets/script/settings.py. */
const isBackground = (v: unknown) =>
  v === null || v === 'blur' ||
  (hasText(v, 500) && !/\0|\p{Surrogate}/u.test(v as string) && /^(#[0-9a-f]{6}|[^\n]+\.(png|jpe?g|webp))$/i.test(v as string))

const VALIDATORS: Record<keyof ReelSettings, (value: unknown) => boolean> = {
  fit: (v) => v === 'crop' || v === 'blur',
  removeSilence: isBoolean,
  silenceDb: isUsableNumber,
  minSilence: isUsableNumber,
  music: (v) => v === null || typeof v === 'string',
  musicVolume: isUsableNumber,
  duck: isBoolean,
  normalize: isBoolean,
  studioSound: isBoolean,
  maxLength: (v) => v === null || isUsableNumber(v),
  captions: isBoolean,
  captionStyle: (v) => v === 'outline' || v === 'box' || v === 'highlight',
  captionPosition: (v) => v === 'bottom' || v === 'middle' || v === 'top',
  captionColor: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v),
  captionLength: (v) => v === 'full' || v === 'short',
  beatSync: isBoolean,
  reframe: isBoolean,
  musicStart: isUsableNumber,
  voice: (v) => v === null || typeof v === 'string',
  cutTimes: (v) => Array.isArray(v) && v.every((x: unknown) => isUsableNumber(x) && x >= 0),
  voiceover: (v) => v === null || typeof v === 'string',
  voiceoverStart: (v) => isUsableNumber(v) && v >= 0,
  reference: (v) => v === null || typeof v === 'string',
  matchPacing: isBoolean,
  aspect: (v) => v === '9:16' || v === '16:9' || v === '1:1' || v === '4:5',
  resolution: (v) => v === 720 || v === 1080 || v === 2160,
  fps: (v) => v === 24 || v === 25 || v === 30 || v === 60,
  firstCut: (v) => v === 'everything' || v === 'highlights',
  language: (v) => v === null || (typeof v === 'string' && LANGUAGE_CODE.test(v)),
  speakers: (v) => v === null || (Number.isInteger(v) && (v as number) >= 1),
  angles: isAngles,
  angleLayout: (v) => v === 'auto' || v === 'speaker' || v === 'split' || v === 'corner',
  background: isBackground,
  hook: (v) => v === null || (typeof v === 'string' && [...v].length <= TITLE_CHARS),
  popups: (v) => v === 'off' || v === 'above' || v === 'behind',
  zoomCuts: isBoolean,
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
  const parsed = settings as unknown as ReelSettings
  // 0 and null both mean no cap; another must hold at least one frame, as reel.py counts them
  if (parsed.maxLength && parsed.maxLength * parsed.fps <= 0.5) throw new Error('reel.settings.json: "maxLength" has an invalid value')
  return { ...parsed, angles: parsed.angles.map((a) => ({ ...a, speaker: a.speaker ?? null })) }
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

const MAX_LAYERS_CHARS = 1_000_000
/** STYLES in assets/script/layers.py. */
const STYLES: TitleLayer['style'][] = ['headline', 'lower-third', 'hook']

/** Characters as Python counts them, so an emoji is one. */
const hasText = (v: unknown, longest: number) => typeof v === 'string' && v !== '' && [...v].length <= longest
const isTime = (v: unknown): v is number => typeof v === 'number' && Math.abs(v) < 1e12

/** A plain name that stays in the project folder. Half a surrogate pair is no name a file can have. */
const inFolder = (v: unknown) => hasText(v, 500) && !/\0|\p{Surrogate}/u.test(v as string) && clipName(v as string) !== null

/** Whether a layer can show this file as B-roll: a video or a picture in the folder, never the render itself. */
function isBroll(v: unknown): boolean {
  if (!inFolder(v)) return false
  const name = (v as string).toLowerCase()
  return (isPicture(name) || VIDEO_EXTENSIONS.some((end) => name.endsWith(end))) && clipName(name) !== 'reel.mp4'
}

/** Whether a value is one of a list of words. */
const isOneOf = (words: readonly string[], v: unknown) => typeof v === 'string' && words.includes(v)

/** What is wrong with a card, or null. problem in assets/script/cards.py refuses the same ones. */
function cardProblem(card: unknown): string | null {
  if (!isRecord(card)) return '"card" must be an object, or null'
  if (!isOneOf(CARD_LOOKS, card.look)) return `"look" of "card" must be one of ${CARD_LOOKS.join(', ')}`
  const { lines } = card
  const ok =
    Array.isArray(lines) && lines.length > 0 && lines.length <= CARD_LINES &&
    lines.every((line: unknown) => typeof line === 'string' && [...line].length <= CARD_CHARS) &&
    (lines as string[]).some((line) => line.trim() !== '')
  return ok ? null : `"lines" of "card" must be 1 to ${CARD_LINES} lines of at most ${CARD_CHARS} characters, not all empty`
}

/** What is wrong with a layer, or null. _problem in assets/script/layers.py refuses the same ones. */
function layerProblem(layer: unknown): string | null {
  if (!isRecord(layer)) return 'it is not an object'
  const { id, file, start, end, kind } = layer
  if (!hasText(id, 100)) return '"id" must be some text'
  if (!inFolder(file)) return '"file" must name a clip in the project folder'
  if (!isTime(start) || !isTime(end) || start < 0 || end <= start) {
    return '"start" and "end" must be seconds in the clip, the end after the start'
  }
  if (!hasText(kind, 40)) return '"kind" must say what it is'
  if (kind === 'media') {
    const { media, from, placement, spot, card } = layer
    if (!isBroll(media)) return '"media" must name a video or a .png, .jpg or .webp picture in the project folder'
    if (!isTime(from) || from < 0) return '"from" must be seconds into the B-roll, 0 or more'
    if (!isOneOf(PLACEMENTS, placement)) return `"placement" must be one of ${PLACEMENTS.join(', ')}`
    const spots = placement === 'popup' || placement === 'behind' ? SPOTS[placement] : null
    if (spots && spot !== undefined && spot !== null && !isOneOf(spots, spot)) {
      return `"spot" of a "${placement}" must be one of ${spots.join(', ')}, or null`
    }
    return card === undefined || card === null ? null : cardProblem(card)
  }
  if (kind === 'angle') return inFolder(layer.show) ? null : '"show" must be a camera\'s file, "split" or "corner"'
  if (kind !== 'title') return null
  const { text, subtitle, style } = layer
  if (!hasText(text, TITLE_CHARS) || (text as string).trim() === '') return `"text" must be 1 to ${TITLE_CHARS} characters`
  if (subtitle !== undefined && subtitle !== null && !(typeof subtitle === 'string' && [...subtitle].length <= TITLE_CHARS)) {
    return `"subtitle" must be at most ${TITLE_CHARS} characters, or null`
  }
  return isOneOf(STYLES, style) ? null : `"style" must be one of ${STYLES.join(', ')}`
}

/**
 * Reads layers.json: the layers as they are, unknown fields and kinds included, and whatever else the file holds
 * (`rest`), to be written back. Throws an Error saying what is wrong.
 */
export function parseLayers(text: string): { layers: Layer[]; rest: Record<string, unknown> } {
  if (text.length > MAX_LAYERS_CHARS) throw new Error('layers.json is too big to be a list of layers')
  const data = parseJson(text, 'layers.json')
  if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.layers) || data.layers.length > MAX_LAYERS) {
    throw new Error(`layers.json must hold "version": 1 and a list of at most ${MAX_LAYERS} "layers"`)
  }
  const ids = new Set<unknown>()
  data.layers.forEach((layer: unknown, i) => {
    const problem = layerProblem(layer) ?? (ids.has((layer as Layer).id) ? '"id" is used twice' : null)
    if (problem) throw new Error(`layers.json: layer ${i + 1}: ${problem}`)
    ids.add((layer as Layer).id)
  })
  return { layers: data.layers as Layer[], rest: data }
}
