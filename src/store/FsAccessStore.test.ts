import { FakeDirectoryHandle, asHandle } from '../test/fakeFs'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from './FsAccessStore'
import { runStoreContract } from './storeContract'

// The store polls with setInterval; fake timers let a test run one poll on demand.
beforeEach(() => {
  vi.useFakeTimers()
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
