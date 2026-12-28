import { IDBFactory } from 'fake-indexeddb'
import { forgetRecent, listRecents, saveRecent } from './recents'

/** IndexedDB can only clone plain data, so tests use data-only handles; real handles clone fine in browsers. */
const handle = (name: string) => ({ kind: 'directory', name }) as unknown as FileSystemDirectoryHandle
const names = async () => (await listRecents()).map((r) => r.name)

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

describe('recent folders', () => {
  it('starts empty', async () => {
    expect(await listRecents()).toEqual([])
  })

  it('keeps the handle and when it was opened', async () => {
    await saveRecent(handle('trip'))
    const [recent] = await listRecents()
    expect(recent.name).toBe('trip')
    expect(recent.handle.name).toBe('trip')
    expect(typeof recent.openedAt).toBe('number')
  })

  it('lists newest first and keeps only the 8 newest', async () => {
    for (let i = 1; i <= 9; i++) await saveRecent(handle(`p${i}`))
    expect(await names()).toEqual(['p9', 'p8', 'p7', 'p6', 'p5', 'p4', 'p3', 'p2'])
  })

  it('moves a folder to the top instead of listing it twice when it is opened again', async () => {
    for (const n of ['a', 'b', 'c']) await saveRecent(handle(n))
    await saveRecent(handle('a'))
    expect(await names()).toEqual(['a', 'c', 'b'])
  })

  it('forgets the folder asked for', async () => {
    for (const n of ['a', 'b', 'c']) await saveRecent(handle(n))
    const [, b] = await listRecents()
    await forgetRecent(b.id)
    expect(await names()).toEqual(['c', 'a'])
    await saveRecent(handle('other'))
    expect(await names()).toEqual(['other', 'c', 'a'])
  })
})
