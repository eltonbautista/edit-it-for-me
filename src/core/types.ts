/** One line of cuts.txt. Times are seconds in the source clip; `end: null` means "end of the clip". */
export interface Cut {
  id: string
  file: string
  start: number
  end: number | null
  /** Comment lines (without the leading "# ") that sat directly above this cut; joined with "\n". */
  note?: string
  /** The line exactly as read from cuts.txt. Written back unchanged while file, start and end still match it. */
  line?: string
  /** The blank and comment lines exactly as read above this cut. Written back unchanged while `note` still matches. */
  lead?: string[]
}

export interface CutsDoc {
  cuts: Cut[]
  /** Comment lines after the last cut, without the leading "# ". */
  trailingComments: string[]
  /** The lines after the last cut exactly as read (blank lines and comment style kept). */
  trailingRaw?: string[]
  /** The file used Windows line endings; new and edited lines use them too. */
  eol?: '\r\n'
  /** The file did not end with a line break, so it is written back without one. */
  noFinalNewline?: true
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
  /** Clean up voices in the render. */
  studioSound: boolean
  maxLength: number | null
  /** Burn captions, drawn from the transcripts, into the video. */
  captions: boolean
  /** White with a dark outline, white on a box, or outlined with the word being said in `captionColor`. */
  captionStyle: 'outline' | 'box' | 'highlight'
  captionPosition: 'bottom' | 'middle' | 'top'
  /** The highlight colour, like "#FFD400". */
  captionColor: string
  /** A line or two at a time, or two to four words in larger letters. */
  captionLength: 'full' | 'short'
  /** Snap each cut to the music's beat (only with music). */
  beatSync: boolean
  /** Follow faces when a landscape clip is cropped to vertical. */
  reframe: boolean
  /** Where in the song the music starts, in seconds. With beat sync it starts on the first beat after this. */
  musicStart: number
  /** The macOS `say` voice for narration.txt; null is the system voice. */
  voice: string | null
  /** Song times (seconds) where each cut ends. Empty means automatic: cuts land on the beat. */
  cutTimes: number[]
  /** An audio file in the folder (your own voice, or another tool's) laid over the reel; replaces narration.txt. */
  voiceover: string | null
  /** Seconds into the reel at which the voiceover file starts. */
  voiceoverStart: number
  /** A link (YouTube, Instagram, TikTok, ...) or a video file in the folder whose edit yours should resemble. */
  reference: string | null
  /** Reshape the cuts' lengths to the reference's rhythm (only with a reference). */
  matchPacing: boolean
  /** Shape of the reel. */
  aspect: '9:16' | '16:9' | '1:1' | '4:5'
  /** Length of the reel's short side, in pixels. */
  resolution: 720 | 1080 | 2160
  fps: 24 | 25 | 30 | 60
  /** What the first cuts.txt holds: every clip whole, or suggested highlights. */
  firstCut: 'everything' | 'highlights'
  /** The language spoken in the clips, like "en"; null lets the transcriber decide. */
  language: string | null
  /** How many people speak; null works it out, 1 turns speaker detection off. Used when a clip is first transcribed. */
  speakers: number | null
  /**
   * Cameras on one conversation, at most four. The first is the main one: cuts.txt cuts it, and its sound and
   * transcript are used. Fewer than two means just the clips themselves.
   */
  angles: CameraAngle[]
  /** How the cameras share the frame: the one of whoever talks, both, a small second one, or a mix ("auto"). */
  angleLayout: 'auto' | 'speaker' | 'split' | 'corner'
  /**
   * What goes behind the people in the footage: null keeps it, "blur", a "#RRGGBB" colour, or a picture in the folder.
   * Only the render shows it.
   */
  background: string | null
  /** Words in a box at the top for the first seconds of the reel: "" is the first thing said, null no box. */
  hook: string | null
  /**
   * Pictures and graphics placed on what is said when the reel is rendered: above the speaker's head, or behind them,
   * cut out of the footage. "off" also hides those already placed.
   */
  popups: 'off' | 'above' | 'behind'
  /** Every other sentence is shown a little closer. */
  zoomCuts: boolean
}

export interface CameraAngle {
  /** A video in the project folder. */
  file: string
  /** Who this camera shows, by their name in the main one's transcript. */
  speaker: string | null
}

/** The defaults reel.py uses for any option not in reel.settings.json. Keep in step with assets/script/settings.py. */
export const DEFAULT_SETTINGS: ReelSettings = {
  fit: 'crop',
  removeSilence: false,
  silenceDb: -35,
  minSilence: 0.7,
  music: null,
  musicVolume: 0.5,
  duck: true,
  normalize: true,
  studioSound: false,
  maxLength: null,
  captions: false,
  captionStyle: 'outline',
  captionPosition: 'bottom',
  captionColor: '#FFD400',
  captionLength: 'full',
  beatSync: true,
  reframe: true,
  musicStart: 0,
  voice: null,
  cutTimes: [],
  voiceover: null,
  voiceoverStart: 0,
  reference: null,
  matchPacing: true,
  aspect: '9:16',
  resolution: 1080,
  fps: 30,
  firstCut: 'everything',
  language: null,
  speakers: null,
  angles: [],
  angleLayout: 'auto',
  background: null,
  hook: null,
  popups: 'off',
  zoomCuts: false,
}

/** status.json, written by reel.py: what the render is doing now. */
export interface RenderStatus {
  state: 'working' | 'idle' | 'failed'
  message: string
  /** When it was last written, in ms since 1970. */
  updated: number
}

interface ClipSummary {
  file: string
  duration: number
  width: number
  height: number
  hdr: boolean
  hasAudio: boolean
  scenes: number[]
  transcript: { start: number; end: number; text: string }[]
}

/** One spoken word, timed in seconds from the clip's start. */
export interface Word {
  start: number
  end: number
  text: string
  speaker: string | null
}

/** transcripts/<clip>.json, made by transcribe.py; after that the app keeps the user's corrections in it. */
export interface Transcript {
  version: 1
  /** The clip's path from the project folder (see clipName). */
  clip: string
  /** The clip's size in bytes when it was transcribed: another size means the transcript is stale. */
  size: number
  /** The language chosen for the clip, else the one Whisper heard; null when neither. */
  language: string | null
  words: Word[]
  /** Loudness for the waveform, 0..100, twenty a second. */
  peaks: number[]
}

/**
 * One thing laid over the reel (layers.json). It sits on a moment of a clip, `start` to `end` seconds into `file`, so
 * it follows that footage around the edit. A layer read from the file keeps any fields it has beyond these.
 */
export interface LayerBase {
  id: string
  file: string
  start: number
  end: number
  kind: string
  /** Placed by popups.py, which may move or drop it; one the user has changed is theirs, and has no mark. */
  auto?: boolean
}

/** A title, lower third, or words in a box as the reel opens. */
export interface TitleLayer extends LayerBase {
  kind: 'title'
  text: string
  /** The second line; a file may leave it out. */
  subtitle: string | null
  style: 'lower-third' | 'headline' | 'hook'
}

/** Where a popup goes: above the head, over the chest, or beside the speaker. */
export type PopupSpot = 'top' | 'low' | 'left' | 'right'
/** Where the speaker stands in front of a picture put behind them; "large" is as big as without one. */
export type SpeakerSpot = 'right' | 'left' | 'middle' | 'large'

/** A graphic made of a few words; cards.py draws it. */
export interface Card {
  look: 'number' | 'words' | 'list' | 'versus' | 'steps' | 'quote' | 'chat' | 'search' | 'emoji'
  lines: string[]
}

/** B-roll: a video or a still picture shown over the moment, while the voice carries on. */
export interface MediaLayer extends LayerBase {
  kind: 'media'
  /** The video or picture, as a path from the project folder. */
  media: string
  /** Where in the B-roll it starts, in seconds; a picture has no use for it. */
  from: number
  /** All of the frame, a small one in the corner, a popup, or behind whoever talks. */
  placement: 'full' | 'corner' | 'popup' | 'behind'
  /** For a popup a PopupSpot, for a picture behind a SpeakerSpot; none is the first of them (SPOTS in layers.ts). */
  spot?: PopupSpot | SpeakerSpot | null
  /** What the picture was drawn from, when it was: the render draws it again when this changes. */
  card?: Card | null
}

/** A camera the user asked for over the moment, when there are several (settings.angles). */
export interface AngleLayer extends LayerBase {
  kind: 'angle'
  /** A camera's file name, "split" or "corner". */
  show: string
}

/** A title, B-roll, a camera change, or a layer of a kind this version does not draw, which is kept as it is. */
export type Layer = TitleLayer | MediaLayer | AngleLayer | LayerBase

/** summary.json, written by summarize.py */
export interface Summary {
  version: 1
  clips: ClipSummary[]
}

/** A reference video taken apart by style.py (style.json): what makes its edit feel the way it does. */
export interface StyleBreakdown {
  /** The link or file name it was made from. */
  source: string
  title: string | null
  duration: number
  width: number
  height: number
  /** Length in seconds of each shot, in order. */
  shots: number[]
  pace: { count: number; median: number; shortest: number; longest: number; trend: 'steady' | 'speeding up' | 'slowing down' }
  /** bpm is null when the music has no clear beat; onBeat is the share (0-1) of cuts that land on it. */
  tempo: { bpm: number | null; onBeat: number | null }
  sound: { loudness: number | null }
  /** Both 0-1. */
  look: { brightness: number; motion: number }
  /** True when style-sheet.jpg (twelve frames in one picture) was made. */
  sheet: boolean
}

/** style.py could not get or read the reference; `error` says why in plain words. */
export interface StyleFailure {
  source: string
  error: string
}

export type StyleProfile = StyleBreakdown | StyleFailure
