/**
 * Stand-ins for the browser's camera, screen and MediaRecorder, which jsdom doesn't have. A recording's data is text,
 * so a test can read what ended up in the file. Test code only.
 */
export class FakeTrack {
  readonly kind: 'audio' | 'video'
  readonly label: string
  readyState: 'live' | 'ended' = 'live'
  private readonly ended: (() => void)[] = []

  constructor(kind: 'audio' | 'video', label: string) {
    this.kind = kind
    this.label = label
  }

  addEventListener(_type: 'ended', listener: () => void) {
    this.ended.push(listener)
  }

  stop() {
    this.readyState = 'ended'
  }

  /** The browser ends it: "Stop sharing", or a camera pulled out. */
  end() {
    this.readyState = 'ended'
    for (const listener of this.ended) listener()
  }
}

export class FakeStream {
  private readonly tracks: FakeTrack[]
  constructor(tracks: FakeTrack[]) {
    this.tracks = tracks
  }
  getTracks = () => this.tracks
  getVideoTracks = () => this.tracks.filter((track) => track.kind === 'video')
  getAudioTracks = () => this.tracks.filter((track) => track.kind === 'audio')
}

export class FakeRecorder {
  static made: FakeRecorder[] = []
  static types: string[] = []
  static isTypeSupported = (type: string) => FakeRecorder.types.includes(type)

  readonly stream: FakeStream
  readonly options: { mimeType: string }
  state: 'inactive' | 'recording' = 'inactive'
  /** What stop() still has to hand over. */
  last = 'end'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((event: { error: DOMException }) => void) | null = null

  constructor(stream: FakeStream, options: { mimeType: string }) {
    this.stream = stream
    this.options = options
    FakeRecorder.made.push(this)
  }

  start() {
    this.state = 'recording'
  }

  /** Data arriving while it records. */
  give(text: string) {
    this.ondataavailable?.({ data: new Blob([text]) })
  }

  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.give(this.last)
      this.onstop?.()
    })
  }

  /** As the browser does it: the error, then what was left, then stop. */
  fail(message: string) {
    this.onerror?.({ error: new DOMException(message, 'UnknownError') })
    this.stop()
  }
}

export interface FakeMedia {
  /** Every track handed out. */
  tracks: FakeTrack[]
  getUserMedia: ReturnType<typeof vi.fn>
  getDisplayMedia: ReturnType<typeof vi.fn>
}

/** Puts the fakes where the browser's own would be, until vi.unstubAllGlobals(). */
export function fakeMedia(types = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/webm']): FakeMedia {
  FakeRecorder.made = []
  FakeRecorder.types = types
  const tracks: FakeTrack[] = []
  const stream = (...wanted: [FakeTrack['kind'], string][]) => {
    const made = wanted.map(([kind, label]) => new FakeTrack(kind, label))
    tracks.push(...made)
    return new FakeStream(made)
  }
  const getUserMedia = vi.fn(async (constraints: MediaStreamConstraints) =>
    stream(['audio', 'mic'], ...(constraints.video ? [['video', 'camera'] as ['video', string]] : [])))
  const getDisplayMedia = vi.fn(async () => stream(['video', 'screen']))
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  vi.stubGlobal('MediaStream', FakeStream)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia, getDisplayMedia } }))
  return { tracks, getUserMedia, getDisplayMedia }
}
