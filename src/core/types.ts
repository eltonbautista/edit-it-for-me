/** One line of cuts.txt. Times are seconds in the source clip; `end: null` means "end of the clip". */
export interface Cut {
  id: string
  file: string
  start: number
  end: number | null
  /** Comment lines (without the leading "# ") that sat directly above this cut; joined with "\n". */
  note?: string
}

export interface CutsDoc {
  cuts: Cut[]
  /** Comment lines after the last cut, without the leading "# ". */
  trailingComments: string[]
}

/** reel_maker.py refuses a segment this short or shorter, so no cut may be. */
export const MIN_CUT_SECONDS = 0.05

export interface ParseError {
  /** 1-based line number in cuts.txt */
  line: number
  message: string
}

export interface ReelSettings {
  fit: 'crop' | 'blur'
  removeSilence: boolean
  silenceDb: number
  minSilence: number
  music: string | null
  musicVolume: number
  duck: boolean
  normalize: boolean
  maxLength: number | null
}

/** The defaults reel_maker.py uses when a flag is not given. */
export const DEFAULT_SETTINGS: ReelSettings = {
  fit: 'crop',
  removeSilence: false,
  silenceDb: -35,
  minSilence: 0.7,
  music: null,
  musicVolume: 0.15,
  duck: true,
  normalize: true,
  maxLength: null,
}

export interface ClipSummary {
  file: string
  duration: number
  width: number
  height: number
  hdr: boolean
  hasAudio: boolean
  scenes: number[]
  transcript: { start: number; end: number; text: string }[]
}

/** summary.json, written by summarize.py */
export interface Summary {
  version: 1
  clips: ClipSummary[]
}
