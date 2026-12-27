import cases from '../../assets/script/tests/layers_cases.json'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Layer, Transcript } from '../core/types'
import { WriteConflictError } from './ProjectStore'
import type { ChangeKind, ProjectStore } from './ProjectStore'

export interface Harness {
  store: ProjectStore
  /** Simulates someone else (Claude, a script) writing a file in the project folder. */
  externalWrite(file: string, text: string): Promise<void>
  /** Simulates someone else deleting a file. */
  externalDelete(file: string): Promise<void>
  /** Lets the store's watch poll run once. */
  tick(): Promise<void>
}

/** Builds a fresh project folder holding `files`. */
type MakeHarness = (files: Record<string, string>) => Promise<Harness>

const SUMMARY = JSON.stringify({
  version: 1,
  clips: [{ file: 'a.mp4', duration: 6, width: 320, height: 240, hdr: false, hasAudio: true, scenes: [3], transcript: [] }],
})

const transcript = (clip: string, text = 'hello'): Transcript => ({
  version: 1, clip, size: 5, language: null, words: [{ start: 0.5, end: 1, text, speaker: null }], peaks: [0, 100],
})

/** Rules every ProjectStore must follow, whatever it stores files in. */
export function runStoreContract(make: MakeHarness): void {
  describe('ProjectStore contract', () => {
    it('has a name', async () => {
      const { store } = await make({})
      expect(store.name).not.toBe('')
    })

    describe('cuts.txt', () => {
      it('reads null when the file does not exist', async () => {
        const { store } = await make({})
        expect(await store.readCuts()).toBeNull()
      })

      it('reads a file that is already there', async () => {
        const { store } = await make({ 'cuts.txt': 'a.mp4 1 2\n' })
        expect((await store.readCuts())?.text).toBe('a.mp4 1 2\n')
      })

      it('writes, then reads back the same text with the modified time writeCuts returned', async () => {
        const { store } = await make({})
        const modified = await store.writeCuts('a.mp4 1 2\n')
        expect(await store.readCuts()).toEqual({ text: 'a.mp4 1 2\n', modified })
      })

      it('overwrites an earlier version', async () => {
        const { store } = await make({ 'cuts.txt': 'old\n' })
        await store.writeCuts('new\n')
        expect((await store.readCuts())?.text).toBe('new\n')
      })
    })

    describe('style.json', () => {
      const BREAKDOWN = JSON.stringify({
        version: 1, source: 'ref.mp4', title: null, duration: 20, width: 1080, height: 1920, shots: [2, 3],
        pace: { count: 2, median: 2.5, shortest: 2, longest: 3, trend: 'steady' },
        tempo: { bpm: 75, onBeat: 0.8 }, sound: { loudness: -14 }, look: { brightness: 0.5, motion: 0.02 }, sheet: true,
      })

      it('reads null when style.py has not made one', async () => {
        const { store } = await make({})
        expect(await store.readStyle()).toBeNull()
      })

      it('reads the breakdown, with no sheet URL when there is no picture', async () => {
        const { store } = await make({ 'style.json': BREAKDOWN })
        const got = await store.readStyle()
        expect(got?.profile).toMatchObject({ source: 'ref.mp4', pace: { count: 2 }, tempo: { bpm: 75 } })
        expect(got?.sheetUrl).toBeNull()
        expect(got?.modified).toEqual(expect.any(Number))
      })

      it('gives the contact sheet as an object URL when style-sheet.jpg is there', async () => {
        const { store } = await make({ 'style.json': BREAKDOWN, 'style-sheet.jpg': 'jpeg bytes' })
        expect((await store.readStyle())?.sheetUrl).toMatch(/^blob:/)
      })

      it('reads a failure the reference ran into, with the reason', async () => {
        const { store } = await make({ 'style.json': JSON.stringify({ source: 'https://x.y/v', error: 'blocked' }) })
        expect((await store.readStyle())?.profile).toEqual({ source: 'https://x.y/v', error: 'blocked' })
      })

      it('rejects a file that is not a breakdown', async () => {
        const { store } = await make({ 'style.json': '{"source":"a","pace":3}' })
        await expect(store.readStyle()).rejects.toThrow(/style\.json/)
      })

      it('changes modified when style.py writes it again', async () => {
        const { store, externalWrite } = await make({ 'style.json': BREAKDOWN })
        const first = (await store.readStyle())?.modified
        await externalWrite('style.json', BREAKDOWN.replace('ref.mp4', 'other.mp4'))
        expect((await store.readStyle())?.modified).not.toBe(first)
      })
    })

    describe('status.json', () => {
      const STATUS = '{"state":"working","message":"Rendering 3 cuts...","updated":1700000000000}'

      it('reads null when the render command has never run', async () => {
        expect(await (await make({})).store.readStatus()).toBeNull()
      })

      it('reads what the render is doing', async () => {
        const { store } = await make({ 'status.json': STATUS })
        expect(await store.readStatus()).toEqual({ state: 'working', message: 'Rendering 3 cuts...', updated: 1700000000000 })
      })

      it('counts a file it cannot read as none', async () => {
        const { store } = await make({ 'status.json': '{"state":' })
        expect(await store.readStatus()).toBeNull()
      })

      it('reports each time the render command writes it', async () => {
        const { store, externalWrite, tick } = await make({})
        const seen: ChangeKind[] = []
        store.watch((kind) => seen.push(kind), 50)
        await tick()
        await externalWrite('status.json', STATUS)
        await tick()
        expect(seen).toEqual(['status'])
      })
    })

    describe('shorts', () => {
      const FILES = { 'cuts.txt': 'a.mp4 0 5\n', 'reel.settings.json': '{"fit":"blur"}', 'reel.mp4': 'main', 'plan.txt': 'boat' }
      const short = { ...DEFAULT_SETTINGS, captions: true }

      it('lists none when there is no shorts folder', async () => {
        const { store } = await make({})
        expect(await store.listShorts()).toEqual([])
        expect(store.short).toBeNull()
      })

      it('lists the cut lists in shorts/ by name, leaving out bad names', async () => {
        const { store } = await make({ 'shorts/b.txt': '', 'shorts/A.txt': '', 'shorts/reel.txt': '', 'shorts/a.b.txt': '', 'shorts/c.mp4': '' })
        expect(await store.listShorts()).toEqual(['A', 'b'])
      })

      it('makes a short with its own cuts and settings, and leaves the main video alone', async () => {
        const { store } = await make(FILES)
        await store.createShort('teaser', 'a.mp4 1 2\n', short)
        expect(await store.listShorts()).toEqual(['teaser'])
        const other = store.forShort('teaser')
        expect([other.short, other.name]).toEqual(['teaser', store.name])
        expect((await other.readCuts())?.text).toBe('a.mp4 1 2\n')
        expect(await other.readSettings()).toEqual(short)
        expect(await other.getRenderUrl()).toBeNull()
        await other.writeCuts('a.mp4 1 3\n')
        await other.writeSettings({ ...short, fit: 'crop', studioSound: true })
        expect((await store.readCuts())?.text).toBe('a.mp4 0 5\n')
        expect((await store.readSettings())?.fit).toBe('blur')
        expect((await other.readSettings())?.studioSound).toBe(true)
        expect(await store.getRenderUrl()).not.toBeNull()
      })

      it('shares the plan, the layers and the transcripts with the main video', async () => {
        const { store } = await make(FILES)
        await store.createShort('teaser', 'a.mp4 1 2\n', short)
        const other = store.forShort('teaser')
        expect((await other.readPlan())?.text).toBe('boat')
        await other.writeLayers([{ id: '1', file: 'a.mp4', start: 0, end: 1, kind: 'title', text: 'Hi', subtitle: null, style: 'headline' } as Layer])
        await other.writeTranscript(transcript('a.mp4', 'put right'))
        expect((await store.readLayers())?.layers).toHaveLength(1)
        expect((await store.readTranscripts(['a.mp4']))['a.mp4'].words[0].text).toBe('put right')
      })

      it('refuses to write over a short that changed on disk, naming its file', async () => {
        const { store, externalWrite } = await make(FILES)
        await store.createShort('teaser', 'a.mp4 1 2\n', short)
        const other = store.forShort('teaser')
        const read = await other.readCuts()
        await externalWrite('shorts/teaser.txt', 'a.mp4 2 3\n')
        await expect(other.writeCuts('a.mp4 0 1\n', read!.modified)).rejects.toThrow('shorts/teaser.txt changed on disk')
      })

      it('watches the files of its own version', async () => {
        const { store, externalWrite, tick } = await make(FILES)
        await store.createShort('teaser', 'a.mp4 1 2\n', short)
        const main: ChangeKind[] = []
        const seen: ChangeKind[] = []
        store.watch((kind) => main.push(kind), 50)
        store.forShort('teaser').watch((kind) => seen.push(kind), 50)
        await tick()
        await externalWrite('shorts/teaser.txt', 'a.mp4 2 3\n')
        await externalWrite('shorts/teaser.mp4', 'short render')
        await tick()
        expect(seen).toEqual(['cuts', 'render'])
        expect(main).toEqual([])
      })

      it.each(['../x', '', 'a/b', 'reel', ' x', 'a.b'])('refuses the name "%s"', async (name) => {
        const { store } = await make(FILES)
        await expect(store.createShort(name, 'a.mp4 1 2\n', short)).rejects.toThrow()
        expect(() => store.forShort(name)).toThrow()
        expect(await store.listShorts()).toEqual([])
        expect((await store.readCuts())?.text).toBe('a.mp4 0 5\n')
      })

      it.each(['shorts/Teaser.txt', 'shorts/teaser.settings.json', 'shorts/teaser.mp4'])('never writes over %s', async (file) => {
        const { store } = await make({ [file]: 'mine' })
        await expect(store.createShort('teaser', 'a.mp4 1 2\n', short)).rejects.toThrow(/already/)
        expect(await store.listShorts()).toEqual(file.endsWith('.txt') ? ['Teaser'] : [])
        if (file.endsWith('.txt')) expect((await store.forShort('Teaser').readCuts())?.text).toBe('mine')
      })
    })

    describe('plan.txt', () => {
      it('reads null when the file does not exist', async () => {
        const { store } = await make({})
        expect(await store.readPlan()).toBeNull()
      })

      it('reads a file that is already there', async () => {
        const { store } = await make({ 'plan.txt': 'open with the boat\n' })
        expect((await store.readPlan())?.text).toBe('open with the boat\n')
      })

      it('writes, then reads back the same text with the modified time writePlan returned', async () => {
        const { store } = await make({})
        const modified = await store.writePlan('drop cut 4\n')
        expect(await store.readPlan()).toEqual({ text: 'drop cut 4\n', modified })
      })

      it('overwrites an earlier version, even one someone else wrote (last write wins)', async () => {
        const { store, externalWrite } = await make({ 'plan.txt': 'old\n' })
        await store.readPlan()
        await externalWrite('plan.txt', 'claude was here\n')
        await store.writePlan('mine\n')
        expect((await store.readPlan())?.text).toBe('mine\n')
      })

      it('keeps text with blank lines and no trailing newline exactly as typed', async () => {
        const { store } = await make({})
        await store.writePlan('one\n\ntwo')
        expect((await store.readPlan())?.text).toBe('one\n\ntwo')
      })

      it('does not touch cuts.txt', async () => {
        const { store } = await make({})
        await store.writePlan('a plan\n')
        expect(await store.readCuts()).toBeNull()
      })
    })

    describe('writing over a cuts.txt that changed since it was read', () => {
      it('refuses, and leaves the other writer\'s file alone', async () => {
        const { store, externalWrite } = await make({ 'cuts.txt': 'a.mp4 1 2\n' })
        const read = await store.readCuts()
        await externalWrite('cuts.txt', 'claude.mp4 1 2\n')
        await expect(store.writeCuts('mine\n', read!.modified)).rejects.toBeInstanceOf(WriteConflictError)
        expect((await store.readCuts())?.text).toBe('claude.mp4 1 2\n')
      })

      it('writes when the file is still the version the caller read', async () => {
        const { store } = await make({ 'cuts.txt': 'a.mp4 1 2\n' })
        const read = await store.readCuts()
        await store.writeCuts('mine\n', read!.modified)
        expect((await store.readCuts())?.text).toBe('mine\n')
      })

      it('creates the file when the caller saw none and none appeared', async () => {
        const { store } = await make({})
        await store.writeCuts('mine\n', null)
        expect((await store.readCuts())?.text).toBe('mine\n')
      })

      it('refuses when the caller saw no file but one appeared', async () => {
        const { store, externalWrite } = await make({})
        await externalWrite('cuts.txt', 'claude.mp4 1 2\n')
        await expect(store.writeCuts('mine\n', null)).rejects.toBeInstanceOf(WriteConflictError)
      })

      it('writes without a check when the caller gives no expected time', async () => {
        const { store } = await make({ 'cuts.txt': 'old\n' })
        await store.writeCuts('mine\n')
        expect((await store.readCuts())?.text).toBe('mine\n')
      })
    })

    describe('summary.json', () => {
      it('reads null when the file does not exist', async () => {
        expect(await (await make({})).store.readSummary()).toBeNull()
      })
      it('reads a valid summary', async () => {
        const { store } = await make({ 'summary.json': SUMMARY })
        expect((await store.readSummary())?.clips[0].file).toBe('a.mp4')
      })
      it('rejects, naming the file, when the JSON is broken', async () => {
        const { store } = await make({ 'summary.json': '{"version": 1, "cli' })
        await expect(store.readSummary()).rejects.toThrow(/summary\.json/)
      })
    })

    describe('reel.settings.json', () => {
      it('reads null when the file does not exist', async () => {
        expect(await (await make({})).store.readSettings()).toBeNull()
      })
      it('fills in defaults for settings the file leaves out', async () => {
        const { store } = await make({ 'reel.settings.json': '{"fit":"blur"}' })
        expect(await store.readSettings()).toEqual({ ...DEFAULT_SETTINGS, fit: 'blur' })
      })
      it('writes settings and reads them back', async () => {
        const { store } = await make({})
        const settings = { ...DEFAULT_SETTINGS, maxLength: 60, music: 'song.mp3' }
        await store.writeSettings(settings)
        expect(await store.readSettings()).toEqual(settings)
      })
      it('rejects, naming the file, when a value is invalid', async () => {
        const { store } = await make({ 'reel.settings.json': '{"fit":"stretch"}' })
        await expect(store.readSettings()).rejects.toThrow(/reel\.settings\.json/)
      })
      it('writes only what the app changed over a change made meanwhile, which is then reported', async () => {
        const { store, externalWrite, tick } = await make({ 'reel.settings.json': '{"fit":"blur","mine":1}' })
        const read = (await store.readSettings())!
        const seen: ChangeKind[] = []
        const stop = store.watch((kind) => seen.push(kind), 50)
        await tick()
        await externalWrite('reel.settings.json', '{"fit":"blur","duck":false,"mine":2}')
        await store.writeSettings({ ...read, maxLength: 60 })
        expect(await store.readSettings()).toEqual({ ...DEFAULT_SETTINGS, fit: 'blur', duck: false, maxLength: 60 })
        await tick()
        expect(seen).toEqual(['settings'])
        stop()
      })
      it('keeps an outside change through a second save made before the app has read it', async () => {
        const { store, externalWrite } = await make({ 'reel.settings.json': '{"fit":"blur"}' })
        const read = (await store.readSettings())!
        await externalWrite('reel.settings.json', '{"fit":"blur","duck":false}')
        await store.writeSettings({ ...read, maxLength: 60 })
        await store.writeSettings({ ...read, maxLength: 60, fps: 25 })
        expect(await store.readSettings()).toEqual({ ...DEFAULT_SETTINGS, fit: 'blur', duck: false, maxLength: 60, fps: 25 })
      })
      it('keeps a setting it does not know, and does not report a write over nothing new', async () => {
        const { store, externalWrite, tick } = await make({ 'reel.settings.json': '{"fit":"blur","later":[1]}' })
        const read = (await store.readSettings())!
        const seen: ChangeKind[] = []
        const stop = store.watch((kind) => seen.push(kind), 50)
        await tick()
        await store.writeSettings({ ...read, fit: 'crop' })
        await tick()
        expect(seen).toEqual([])
        await externalWrite('reel.settings.json', '{"later":[2]}')
        await store.writeSettings({ ...read, fit: 'crop', fps: 25 })
        await externalWrite('reel.settings.json', 'half')
        await expect(store.writeSettings({ ...read, fit: 'crop', fps: 60 })).rejects.toThrow(/reel\.settings\.json/)
        stop()
      })
      it('writes over a file it could not read, once told to', async () => {
        const { store } = await make({ 'reel.settings.json': 'not json' })
        await expect(store.readSettings()).rejects.toThrow()
        await store.writeSettings(DEFAULT_SETTINGS)
        expect(await store.readSettings()).toEqual(DEFAULT_SETTINGS)
      })
    })

    describe('transcripts', () => {
      const A = JSON.stringify(transcript('a.mp4'))

      it('leaves out a clip with no transcript, also when there is no transcripts folder', async () => {
        const { store } = await make({})
        expect(await store.readTranscripts(['a.mp4', 'sub/b.mp4'])).toEqual({})
      })

      it('writes, then reads back the same transcript, for a clip in a subfolder too', async () => {
        const { store } = await make({})
        const written = transcript('sub/b.mp4')
        await store.writeTranscript(written)
        expect(await store.readTranscripts(['sub/b.mp4'])).toEqual({ 'sub/b.mp4': written })
      })

      it('looks a clip up, and names it, however cuts.txt wrote it', async () => {
        const { store } = await make({ 'transcripts/a.mp4.json': A })
        expect(Object.keys(await store.readTranscripts(['./a.mp4']))).toEqual(['a.mp4'])
      })

      it.each([
        ['broken JSON', '{"version":1,'],
        ['a word that ends before it starts', A.replace('"end":1', '"end":0')],
        ['a time Python would refuse', A.replace('"end":1', '"end":1e13')],
        ['a size that is not a whole number', A.replace('"size":5', '"size":5.5')],
      ])('leaves out %s and still reads the others', async (_, bad) => {
        const { store } = await make({ 'transcripts/a.mp4.json': A, 'transcripts/b.mp4.json': bad })
        expect(Object.keys(await store.readTranscripts(['a.mp4', 'b.mp4']))).toEqual(['a.mp4'])
      })

      it('gives the very same object until the file changes, so an unchanged file is not parsed again', async () => {
        const { store, externalWrite } = await make({ 'transcripts/a.mp4.json': A })
        const first = (await store.readTranscripts(['a.mp4']))['a.mp4']
        expect((await store.readTranscripts(['a.mp4']))['a.mp4']).toBe(first)
        await externalWrite('transcripts/a.mp4.json', A.replace('hello', 'howdy'))
        expect((await store.readTranscripts(['a.mp4']))['a.mp4'].words[0].text).toBe('howdy')
      })

      it.each(['../a.mp4', 'sub/../a.mp4', '/a.mp4', 'sub//a.mp4'])('refuses to write for the clip name %s', async (clip) => {
        const { store } = await make({})
        await expect(store.writeTranscript(transcript(clip))).rejects.toThrow(clip)
      })

      it('does not read outside the folder for a clip named with ".."', async () => {
        const { store } = await make({ 'transcripts/a.mp4.json': A })
        expect(await store.readTranscripts(['../a.mp4'])).toEqual({})
      })

      it('refuses to write one it would not read back', async () => {
        const { store } = await make({})
        const bad = { ...transcript('a.mp4'), words: [{ start: NaN, end: 1, text: 'x', speaker: null }] }
        await expect(store.writeTranscript(bad)).rejects.toThrow(/a\.mp4/)
        expect(await store.readTranscripts(['a.mp4'])).toEqual({})
      })

      it('writes over the version it was told it replaces', async () => {
        const { store } = await make({ 'transcripts/a.mp4.json': A })
        const read = (await store.readTranscripts(['a.mp4']))['a.mp4']
        await store.writeTranscript(transcript('a.mp4', 'mine'), read)
        expect((await store.readTranscripts(['a.mp4']))['a.mp4'].words[0].text).toBe('mine')
      })

      it.each([
        ['changed', (h: Harness) => h.externalWrite('transcripts/a.mp4.json', A.replace('hello', 'theirs'))],
        ['deleted', (h: Harness) => h.externalDelete('transcripts/a.mp4.json')],
      ])('refuses to write over a file someone else %s', async (_, meddle) => {
        const harness = await make({ 'transcripts/a.mp4.json': A })
        const read = (await harness.store.readTranscripts(['a.mp4']))['a.mp4']
        await meddle(harness)
        await expect(harness.store.writeTranscript(transcript('a.mp4', 'mine'), read)).rejects.toBeInstanceOf(WriteConflictError)
        expect((await harness.store.readTranscripts(['a.mp4']))['a.mp4']?.words[0].text).not.toBe('mine')
      })
    })

    describe('layers.json', () => {
      const [first, second, third] = cases.valid as unknown as Layer[]
      const file = (layers: unknown[], more: object = {}) => JSON.stringify({ version: 1, ...more, layers })

      it('reads null when there is none', async () => {
        expect(await (await make({})).store.readLayers()).toBeNull()
      })

      it('writes, then reads back the same layers with the modified time writeLayers returned', async () => {
        const { store } = await make({})
        const modified = await store.writeLayers([first, third], null)
        expect(await store.readLayers()).toEqual({ layers: [first, third], modified })
      })

      it('keeps what it does not know, in a layer and beside the list', async () => {
        const { store } = await make({ 'layers.json': file([second, third], { by: 'claude' }) })
        const read = await store.readLayers()
        await store.writeLayers([...read!.layers, first], read!.modified)
        const after = await store.readLayers()
        expect(after?.layers).toEqual([second, third, first])
        await store.writeLayers([], after!.modified)
        expect(await store.readLayers()).toMatchObject({ layers: [] })
      })

      it.each(cases.invalid)('rejects $why, naming the file and the layer', async ({ layer }) => {
        const { store } = await make({ 'layers.json': file([{ ...first, id: 'ok' }, layer]) })
        await expect(store.readLayers()).rejects.toThrow(/layers\.json.*layer 2/)
      })

      it.each([
        ['broken JSON', '{'],
        ['another version', '{"version":2,"layers":[]}'],
        ['no list', '{"version":1}'],
        ['too many', file(Array.from({ length: 501 }, (_, i) => ({ ...first, id: `${i}` })))],
        ['too big', ' '.repeat(1_000_001)],
        ['the same id twice', file([first, first])],
      ])('rejects %s, naming the file', async (_, text) => {
        const { store } = await make({ 'layers.json': text })
        await expect(store.readLayers()).rejects.toThrow(/layers\.json/)
      })

      it('refuses to write what it would not read back', async () => {
        const { store } = await make({})
        await expect(store.writeLayers([{ ...first, file: '../a.mp4' }], null)).rejects.toThrow(/layers\.json/)
        expect(await store.readLayers()).toBeNull()
      })

      it('refuses to write over a file someone else changed, or made', async () => {
        const { store, externalWrite } = await make({ 'layers.json': file([first]) })
        const read = await store.readLayers()
        await externalWrite('layers.json', file([second]))
        await expect(store.writeLayers([third], read!.modified)).rejects.toBeInstanceOf(WriteConflictError)
        await expect(store.writeLayers([third], null)).rejects.toBeInstanceOf(WriteConflictError)
        expect((await store.readLayers())?.layers).toEqual([second])
      })

      it('reports a change made by someone else, not its own', async () => {
        const { store, externalWrite, tick } = await make({})
        const seen: ChangeKind[] = []
        store.watch((kind) => seen.push(kind), 50)
        await tick()
        await store.writeLayers([first], null)
        await tick()
        expect(seen).toEqual([])
        await externalWrite('layers.json', file([second]))
        await tick()
        expect(seen).toEqual(['layers'])
      })
    })

    describe('clips and render', () => {
      it('lists only video files, sorted, without hidden files or the render', async () => {
        const { store } = await make({
          'b.MOV': 'x', 'a.mp4': 'x', 'c.webm': 'x', '.hidden.mp4': 'x', 'reel.mp4': 'x', 'notes.txt': 'x', 'cuts.txt': 'x',
        })
        expect(await store.listClips()).toEqual(['a.mp4', 'b.MOV', 'c.webm'])
      })

      it('does not list an empty file: a recording that is still going on', async () => {
        const { store } = await make({ 'a.mp4': 'x', 'camera.mp4': '', 'sub/b.mp4': '', 'shot.png': '' })
        expect(await store.listClips(['sub/b.mp4'])).toEqual(['a.mp4'])
        expect(await store.listMedia(['sub/b.mp4'])).toEqual(['a.mp4'])
      })

      it('lists a clip in a subfolder only when it is named and there', async () => {
        const { store } = await make({ 'a.mp4': 'x', 'sub/b.mp4': 'x', 'sub/c.mp4': 'x' })
        expect(await store.listClips()).toEqual(['a.mp4'])
        expect(await store.listClips(['./sub/b.mp4', 'sub/gone.mp4', '../x/y.mp4', 'a.mp4'])).toEqual(['a.mp4', 'sub/b.mp4'])
      })

      it('lists the videos and pictures that can be B-roll, without the render, the style sheet or exports', async () => {
        const { store } = await make({
          'b.MOV': 'x', 'a.png': 'x', 'c.JPG': 'x', 'd.jpeg': 'x', 'e.webp': 'x', 'f.svg': 'x', 'g.gif': 'x', 'song.wav': 'x',
          '.hidden.png': 'x', 'Reel.mp4': 'x', 'style-sheet.jpg': 'x', 'exports/reel.srt': 'x', 'exports/x.png': 'x', 'sub/h.png': 'x',
        })
        expect(await store.listMedia()).toEqual(['a.png', 'b.MOV', 'c.JPG', 'd.jpeg', 'e.webp'])
        expect(await store.listMedia(['./sub/h.png', 'sub/gone.png', '../x/y.png', 'a.png']))
          .toEqual(['a.png', 'b.MOV', 'c.JPG', 'd.jpeg', 'e.webp', 'sub/h.png'])
      })

      it('gives an object URL for a clip in the folder and null for one that is not', async () => {
        const { store } = await make({ 'a.mp4': 'video' })
        expect(await store.getClipUrl('a.mp4')).toMatch(/^blob:/)
        expect(await store.getClipUrl('missing.mp4')).toBeNull()
      })

      it('gives an object URL for a clip in a subfolder', async () => {
        const { store } = await make({ 'b-roll/c.mp4': 'video' })
        expect(await store.getClipUrl('b-roll/c.mp4')).toMatch(/^blob:/)
        expect(await store.getClipUrl('other/c.mp4')).toBeNull()
      })

      it('says when a clip changed, a new time once it is replaced, and null when it is not there', async () => {
        const { store, externalWrite } = await make({ 'b-roll/c.mp4': 'video' })
        const first = await store.getClipModified('b-roll/c.mp4')
        expect(typeof first).toBe('number')
        expect(await store.getClipModified('b-roll/c.mp4')).toBe(first)
        await externalWrite('b-roll/c.mp4', 'another')
        expect(await store.getClipModified('b-roll/c.mp4')).not.toBe(first)
        expect(await store.getClipModified('missing.mp4')).toBeNull()
      })

      it('has no render URL until reel.mp4 exists', async () => {
        expect(await (await make({})).store.getRenderUrl()).toBeNull()
        const { store } = await make({ 'reel.mp4': 'render' })
        const render = await store.getRenderUrl()
        expect(render?.url).toMatch(/^blob:/)
        expect(typeof render?.modified).toBe('number')
      })
    })

    describe('watch', () => {
      async function watching(files: Record<string, string> = { 'cuts.txt': 'a.mp4 1 2\n' }) {
        const harness = await make(files)
        const seen: ChangeKind[] = []
        const stop = harness.store.watch((kind) => seen.push(kind), 50)
        await harness.tick() // the first poll may set the baseline; nothing has changed yet
        expect(seen).toEqual([])
        return { ...harness, seen, stop }
      }

      it('reports a change made by someone else', async () => {
        const { externalWrite, tick, seen } = await watching()
        await externalWrite('cuts.txt', 'b.mp4 1 2\n')
        await tick()
        expect(seen).toEqual(['cuts'])
      })

      it('reports a file that appears, such as summary.json after summarize.py runs', async () => {
        const { externalWrite, tick, seen } = await watching()
        await externalWrite('summary.json', SUMMARY)
        await externalWrite('reel.mp4', 'render')
        await tick()
        expect([...seen].sort()).toEqual(['render', 'summary'])
      })

      it('does not report the store\'s own writes', async () => {
        const { store, tick, seen } = await watching()
        await store.writeCuts('c.mp4 1 2\n')
        await store.writeSettings(DEFAULT_SETTINGS)
        await tick()
        expect(seen).toEqual([])
      })

      it('reports a change made between the caller reading cuts.txt and the first poll', async () => {
        const harness = await make({ 'cuts.txt': 'a.mp4 1 2\n' })
        const read = await harness.store.readCuts()
        await harness.externalWrite('cuts.txt', 'claude.mp4 1 2\n')
        const seen: ChangeKind[] = []
        harness.store.watch((kind) => seen.push(kind), 50, { cuts: read!.modified })
        await harness.tick()
        expect(seen).toEqual(['cuts'])
      })

      it('reports cuts.txt being deleted by someone else', async () => {
        const { externalDelete, tick, seen } = await watching()
        await externalDelete('cuts.txt')
        await tick()
        expect(seen).toEqual(['cuts'])
      })

      it('still reports someone else\'s change after the store wrote', async () => {
        const { store, externalWrite, tick, seen } = await watching()
        await store.writeCuts('c.mp4 1 2\n')
        await tick()
        await externalWrite('cuts.txt', 'd.mp4 1 2\n')
        await tick()
        expect(seen).toEqual(['cuts'])
      })

      it('stops reporting after the stop function is called', async () => {
        const { externalWrite, tick, seen, stop } = await watching()
        stop()
        await externalWrite('cuts.txt', 'e.mp4 1 2\n')
        await tick()
        expect(seen).toEqual([])
      })
    })

    describe('recordings', () => {
      it('keeps what is written, in order, under the name asked for, once closed', async () => {
        const { store } = await make({})
        const recording = await store.createRecording('camera 1.mp4')
        expect(recording.name).toBe('camera 1.mp4')
        await recording.write(new Blob(['one ']))
        await recording.write(new Blob(['two']))
        expect(await store.listClips()).toEqual([])
        await recording.close()
        expect(await store.listClips()).toEqual(['camera 1.mp4'])
      })

      it('never writes over a file, finished or still being recorded: it takes the next free name', async () => {
        const { store } = await make({ 'camera 1.mp4': 'mine', 'camera 1 (2).mp4': '' })
        const third = await store.createRecording('camera 1.mp4')
        const fourth = await store.createRecording('camera 1.mp4')
        expect([third.name, fourth.name]).toEqual(['camera 1 (3).mp4', 'camera 1 (4).mp4'])
        await third.write(new Blob(['new']))
        await third.close()
        expect(await store.listClips()).toEqual(['camera 1 (3).mp4', 'camera 1.mp4'])
      })

      it('leaves no file behind when aborted', async () => {
        const { store } = await make({})
        const recording = await store.createRecording('camera 1.mp4')
        await recording.write(new Blob(['one']))
        await recording.abort()
        expect((await store.createRecording('camera 1.mp4')).name).toBe('camera 1.mp4')
      })
    })
  })
}
