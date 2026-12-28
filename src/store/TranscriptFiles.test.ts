import { TranscriptFiles } from './TranscriptFiles'

const json = (clip: string) =>
  JSON.stringify({ version: 1, clip, size: 1, language: null, words: [{ start: 0, end: 1, text: 'hi', speaker: null }], peaks: [] })

/** One file per clip; `denied` ones throw on reading, as a real folder can. */
function folder(files: Record<string, string>, denied = new Set<string>()) {
  let modified = 1
  return new TranscriptFiles({
    open: async (path) => {
      if (denied.has(path)) throw new DOMException('Not allowed', 'NotReadableError')
      return path in files ? { modified: modified++, text: async () => files[path] } : null
    },
    write: async () => 1,
  })
}

describe('TranscriptFiles.read', () => {
  it('gives the others when one file cannot be read or is no transcript, and says which', async () => {
    const files = { 'transcripts/a.mp4.json': json('a.mp4'), 'transcripts/b.mp4.json': '', 'transcripts/c.mp4.json': '{' }
    const failed: string[] = []
    const found = await folder(files, new Set(['transcripts/b.mp4.json'])).read(['b.mp4', 'c.mp4', 'a.mp4', 'gone.mp4'], (clip) => failed.push(clip))
    expect(Object.keys(found)).toEqual(['a.mp4'])
    expect(failed).toEqual(['b.mp4', 'c.mp4'])
  })

  it('keeps what it read before of a file that cannot be read now', async () => {
    const denied = new Set<string>()
    const transcripts = folder({ 'transcripts/a.mp4.json': json('a.mp4') }, denied)
    const first = (await transcripts.read(['a.mp4']))['a.mp4']
    denied.add('transcripts/a.mp4.json')
    expect((await transcripts.read(['a.mp4']))['a.mp4']).toBe(first)
  })
})
