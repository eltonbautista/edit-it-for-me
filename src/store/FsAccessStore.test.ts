import { DEFAULT_SETTINGS } from '../core/types'
import { FakeDirectoryHandle, asHandle } from '../test/fakeFs'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from './FsAccessStore'
import { runStoreContract } from './storeContract'

// The store polls with setInterval; faking it lets a test run one poll on demand. Its short second look for a file
// that has gone stays real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

runStoreContract(async (files) => {
  const dir = new FakeDirectoryHandle('trip', files)
  return {
    store: new FsAccessStore(asHandle(dir)),
    externalWrite: async (file, text) => dir.externalWrite(file, text),
    externalDelete: async (file) => dir.externalDelete(file),
    tick: async () => {
      await vi.advanceTimersByTimeAsync(60)
      await new Promise((resolve) => setTimeout(resolve, 200)) // a poll that looks again for a missing file
    },
  }
})

describe('FsAccessStore', () => {
  it('is named after the folder and keeps its handle (so it can be saved as a recent folder)', () => {
    const dir = new FakeDirectoryHandle('kampot-trip')
    const store = new FsAccessStore(asHandle(dir))
    expect(store.name).toBe('kampot-trip')
    expect(store.handle).toBe(asHandle(dir))
  })
})

describe('a file replaced while it is being read (the render command or an editor saving)', () => {
  const settings = (fit: string) => JSON.stringify({ fit })
  const transcript = (text: string) =>
    JSON.stringify({ version: 1, clip: 'a.mp4', size: 1, language: null, peaks: [], words: [{ start: 0, end: 1, text, speaker: null }] })
  const status = (message: string) => JSON.stringify({ state: 'working', message, updated: 1 })

  const reads: [string, string, string, (store: FsAccessStore) => Promise<unknown>][] = [
    ['cuts.txt', 'a.mp4 0 1\n', 'a.mp4 0 2\n', async (store) => (await store.readCuts())?.text],
    ['plan.txt', 'old', 'new', async (store) => (await store.readPlan())?.text],
    ['reel.settings.json', settings('crop'), settings('blur'), async (store) => (await store.readSettings())?.fit],
    ['status.json', status('old'), status('new'), async (store) => (await store.readStatus())?.message],
    ['transcripts/a.mp4.json', transcript('old'), transcript('new'), async (store) => (await store.readTranscripts(['a.mp4']))['a.mp4']?.words[0].text],
  ]
  const wanted: Record<string, string> = { 'cuts.txt': 'a.mp4 0 2\n', 'reel.settings.json': 'blur' }

  it.each(reads)('reads the new %s instead of failing', async (path, before, after, read) => {
    const dir = new FakeDirectoryHandle('trip')
    dir.externalWrite(path, before)
    dir.replaceWhileRead(path, after)
    expect(await read(new FsAccessStore(asHandle(dir)))).toBe(wanted[path] ?? 'new')
  })

  it('gives the time of the version it read, so the next save is not refused', async () => {
    const dir = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 0 1\n' })
    dir.replaceWhileRead('cuts.txt', 'a.mp4 0 2\n')
    const store = new FsAccessStore(asHandle(dir))
    const read = await store.readCuts()
    await expect(store.writeCuts('a.mp4 0 3\n', read!.modified)).resolves.toBeGreaterThan(read!.modified)
  })

  it('gives up, saying so, on a file that never holds still', async () => {
    const dir = new FakeDirectoryHandle('trip', { 'cuts.txt': '' })
    dir.replaceWhileRead('cuts.txt', ...Array.from({ length: 20 }, (_, i) => String(i)))
    await expect(new FsAccessStore(asHandle(dir)).readCuts()).rejects.toThrow('could not be read')
  })
})

describe('a short whose files cannot both be written', () => {
  it.each(['teaser.settings.json', 'teaser.txt'])('leaves neither behind (%s failed)', async (failing) => {
    const dir = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 0 5\n' })
    const folder = await dir.getDirectoryHandle('shorts', { create: true })
    folder.unwritable.add(failing)
    const store = new FsAccessStore(asHandle(dir))
    await expect(store.createShort('teaser', 'a.mp4 1 2\n', DEFAULT_SETTINGS)).rejects.toThrow('The disk is full')
    const left: string[] = []
    for await (const entry of folder.values()) left.push(entry.name)
    expect(left).toEqual([])
    folder.unwritable.clear()
    await store.createShort('teaser', 'a.mp4 1 2\n', DEFAULT_SETTINGS)
    expect(await store.listShorts()).toEqual(['teaser'])
  })
})

describe('openProjectFolder', () => {
  it('asks the browser for a read-write folder and returns a store for it', async () => {
    const dir = new FakeDirectoryHandle('trip')
    const picker = vi.fn().mockResolvedValue(dir)
    vi.stubGlobal('showDirectoryPicker', picker)
    const store = await openProjectFolder()
    expect(picker).toHaveBeenCalledWith({ mode: 'readwrite' })
    expect(store?.name).toBe('trip')
  })

  it('returns null when the person closes the picker without choosing', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError')))
    expect(await openProjectFolder()).toBeNull()
  })

  it('lets other errors through', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn().mockRejectedValue(new Error('boom')))
    await expect(openProjectFolder()).rejects.toThrow('boom')
  })
})

describe('reopening a saved folder (permission lapses between visits)', () => {
  it('returns a store when read-write permission is still granted', async () => {
    const dir = new FakeDirectoryHandle('trip')
    const result = await reopen(asHandle(dir))
    expect(result).toBeInstanceOf(FsAccessStore)
    expect(dir.queryCalls).toEqual([{ mode: 'readwrite' }])
  })

  it.each(['prompt', 'denied'] as const)('says "needs-permission" instead of failing when it is %s', async (state) => {
    const dir = new FakeDirectoryHandle('trip')
    dir.permission = state
    expect(await reopen(asHandle(dir))).toBe('needs-permission')
    expect(dir.requestCalls).toEqual([]) // asking needs a click, so reopen must not ask
  })

  it('grantPermission asks the browser (call it from a click) and returns the store when allowed', async () => {
    const dir = new FakeDirectoryHandle('trip')
    dir.permission = 'prompt'
    dir.permissionAfterRequest = 'granted'
    const store = await grantPermission(asHandle(dir))
    expect(store).toBeInstanceOf(FsAccessStore)
    expect(dir.requestCalls).toEqual([{ mode: 'readwrite' }])
  })

  it('grantPermission returns null when the person says no', async () => {
    const dir = new FakeDirectoryHandle('trip')
    dir.permission = 'prompt'
    dir.permissionAfterRequest = 'denied'
    expect(await grantPermission(asHandle(dir))).toBeNull()
  })
})

describe('a file missing for a moment (it is being replaced)', () => {
  const folder = () => {
    const dir = new FakeDirectoryHandle('trip', {
      'cuts.txt': 'a.mp4 0 1\n', 'plan.txt': 'boat\n', 'reel.settings.json': '{"fit":"blur"}',
      'transcripts/a.mp4.json': '{"version":1,"clip":"a.mp4","size":1,"language":null,"words":[],"peaks":[]}',
    })
    return { dir, store: new FsAccessStore(asHandle(dir)) }
  }

  it('is not taken for a cuts.txt that is not there', async () => {
    const { dir, store } = folder()
    dir.missingFor('cuts.txt')
    expect((await store.readCuts())?.text).toBe('a.mp4 0 1\n')
  })

  it('counts as gone when it is still missing at the second look', async () => {
    const { dir, store } = folder()
    await store.readCuts()
    dir.externalDelete('cuts.txt')
    expect(await store.readCuts()).toBeNull()
  })

  it.each<[string, (store: FsAccessStore) => Promise<unknown>]>([
    ['plan.txt', (store) => store.readPlan()],
    ['reel.settings.json', (store) => store.readSettings()],
    ['transcripts/a.mp4.json', async (store) => (await store.readTranscripts(['a.mp4']))['a.mp4']],
  ])('does not lose %s once it has been seen', async (path, read) => {
    const { dir, store } = folder()
    const first = await read(store)
    dir.missingFor(path)
    expect(await read(store)).toEqual(first)
  })

  it('is not reported by the watch as a change', async () => {
    const { dir, store } = folder()
    const read = await store.readCuts()
    const seen: string[] = []
    const stop = store.watch((kind) => seen.push(kind), 50, { cuts: read!.modified })
    dir.missingFor('cuts.txt')
    await vi.advanceTimersByTimeAsync(60)
    await new Promise((resolve) => setTimeout(resolve, 200))
    stop()
    expect(seen).toEqual([])
  })

  it('is not written over when someone else\'s version comes back', async () => {
    const { dir, store } = folder()
    const read = await store.readCuts()
    dir.externalWrite('cuts.txt', 'claude.mp4 1 2\n')
    dir.missingFor('cuts.txt')
    await expect(store.writeCuts('mine\n', read!.modified)).rejects.toThrow(/changed on disk/)
  })
})

describe('FsAccessStore: the folder itself gone', () => {
  it('says so, rather than that a file was deleted', async () => {
    const folder = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 1 2\n' })
    const store = new FsAccessStore(asHandle(folder))
    const seen = (await store.readCuts())!.modified
    folder.gone = true
    await expect(store.readCuts()).rejects.toThrow('The folder "trip" can\'t be found')
    await expect(store.writeCuts('b.mp4 1 2\n', seen)).rejects.toThrow('The folder "trip" can\'t be found')
  })

  it('has the watch report it once', async () => {
    vi.useFakeTimers()
    const folder = new FakeDirectoryHandle('trip', { 'cuts.txt': 'a.mp4 1 2\n' })
    const onChange = vi.fn()
    const stop = new FsAccessStore(asHandle(folder)).watch(onChange, 100)
    await vi.advanceTimersByTimeAsync(150)
    folder.gone = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(onChange.mock.calls).toEqual([['cuts']])
    stop()
    vi.useRealTimers()
  })
})
