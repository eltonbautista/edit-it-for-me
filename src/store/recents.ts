const DB_NAME = 'edit-it-for-me'
const STORE = 'recents'
const MAX_RECENTS = 8

export interface Recent {
  name: string
  handle: FileSystemDirectoryHandle
  openedAt: number
}

/** A saved row. `id` counts up, so a higher id means opened more recently. */
interface Row extends Recent {
  id: number
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function openDb(): Promise<IDBDatabase> {
  const req = indexedDB.open(DB_NAME, 1)
  req.onupgradeneeded = () => {
    req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
  }
  return request(req)
}

/** Runs `work` on the recents store inside one transaction, then closes the database. */
async function withStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openDb()
  try {
    const tx = db.transaction(STORE, mode)
    const result = await work(tx.objectStore(STORE))
    await finished(tx)
    return result
  } finally {
    db.close()
  }
}

const newestFirst = (rows: Row[]) => [...rows].sort((a, b) => b.id - a.id)

/** Real handles know isSameEntry (it survives IndexedDB); data-only handles fall back to the folder name. */
async function isSameFolder(saved: FileSystemDirectoryHandle, other: FileSystemDirectoryHandle): Promise<boolean> {
  return typeof saved.isSameEntry === 'function' ? saved.isSameEntry(other) : saved.name === other.name
}

/** Remembers a folder as the most recent one. Opening the same folder again moves it to the top. */
export async function saveRecent(handle: FileSystemDirectoryHandle): Promise<void> {
  const existing = await withStore('readonly', (store) => request(store.getAll() as IDBRequest<Row[]>))
  const duplicates: number[] = []
  for (const row of existing) if (await isSameFolder(row.handle, handle)) duplicates.push(row.id)

  await withStore('readwrite', async (store) => {
    for (const id of duplicates) store.delete(id)
    store.add({ name: handle.name, handle, openedAt: Date.now() })
    const rows = await request(store.getAll() as IDBRequest<Row[]>)
    for (const old of newestFirst(rows).slice(MAX_RECENTS)) store.delete(old.id)
  })
}

/** Recently opened folders, newest first (at most 8). */
export async function listRecents(): Promise<Recent[]> {
  const rows = await withStore('readonly', (store) => request(store.getAll() as IDBRequest<Row[]>))
  return newestFirst(rows).map(({ name, handle, openedAt }) => ({ name, handle, openedAt }))
}

/** Removes every saved folder with this name. */
export async function forgetRecent(name: string): Promise<void> {
  await withStore('readwrite', async (store) => {
    const rows = await request(store.getAll() as IDBRequest<Row[]>)
    for (const row of rows) if (row.name === name) store.delete(row.id)
  })
}
