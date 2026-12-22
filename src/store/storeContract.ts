import { DEFAULT_SETTINGS } from '../core/types'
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
export type MakeHarness = (files: Record<string, string>) => Promise<Harness>

const SUMMARY = JSON.stringify({
  version: 1,
  clips: [{ file: 'a.mp4', duration: 6, width: 320, height: 240, hdr: false, hasAudio: true, scenes: [3], transcript: [] }],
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
    })

    describe('clips and render', () => {
      it('lists only video files, sorted, without hidden files or the render', async () => {
        const { store } = await make({
          'b.MOV': 'x', 'a.mp4': 'x', 'c.webm': 'x', '.hidden.mp4': 'x', 'reel.mp4': 'x', 'notes.txt': 'x', 'cuts.txt': 'x',
        })
        expect(await store.listClips()).toEqual(['a.mp4', 'b.MOV', 'c.webm'])
      })

      it('gives an object URL for a clip in the folder and null for one that is not', async () => {
        const { store } = await make({ 'a.mp4': 'video' })
        expect(await store.getClipUrl('a.mp4')).toMatch(/^blob:/)
        expect(await store.getClipUrl('missing.mp4')).toBeNull()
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
  })
}
