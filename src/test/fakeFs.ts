/**
 * A tiny in-memory stand-in for the browser's FileSystemDirectoryHandle (folders of text files),
 * covering exactly what FsAccessStore may use. Test code only.
 */
type Permission = 'granted' | 'prompt' | 'denied'
interface Entry {
  text: string
  lastModified: number
}

let clock = 1000
const nextTime = () => (clock += 10)

/** The real handles only take a bare name. */
function checkName(name: string): void {
  if (name === '' || name === '.' || name === '..' || name.includes('/')) throw new TypeError(`Name is not allowed: ${name}`)
}

export class FakeFileHandle {
  readonly kind = 'file'
  readonly name: string
  private readonly dir: FakeDirectoryHandle

  constructor(dir: FakeDirectoryHandle, name: string) {
    this.dir = dir
    this.name = name
  }

  async getFile(): Promise<File> {
    const entry = this.dir.entryOf(this.name)
    if (!entry) throw new DOMException('The file is gone', 'NotFoundError')
    const file = new File([entry.text], this.name, { lastModified: entry.lastModified })
    // Like Chrome: a File can't be read once the file on disk is no longer the one it was taken from.
    file.text = async () => {
      if (this.dir.entryOf(this.name) !== entry) throw new DOMException('The file could not be read', 'NotReadableError')
      return entry.text
    }
    this.dir.replaceIfAsked(this.name)
    return file
  }

  /** Like the real thing, nothing changes on disk until close(). */
  async createWritable() {
    let buffer = ''
    return {
      write: async (data: string | Blob) => {
        buffer += typeof data === 'string' ? data : await data.text()
      },
      close: async () => {
        if (this.dir.unwritable.has(this.name)) throw new DOMException('The disk is full', 'QuotaExceededError')
        this.dir.setEntry(this.name, buffer)
      },
      abort: async () => {
        buffer = ''
      },
    }
  }
}

export class FakeDirectoryHandle {
  readonly kind = 'directory'
  readonly name: string
  /** What queryPermission reports. */
  permission: Permission = 'granted'
  /** What requestPermission answers (and then reports from queryPermission). */
  permissionAfterRequest: Permission = 'granted'
  readonly queryCalls: unknown[] = []
  readonly requestCalls: unknown[] = []
  private readonly files = new Map<string, Entry>()
  private readonly folders = new Map<string, FakeDirectoryHandle>()
  private readonly replacing = new Map<string, string[]>()
  private readonly missing = new Map<string, number>()
  /** Test helper: the folder itself has been moved or deleted, and everything asked of it fails. */
  gone = false

  private look(): void {
    if (this.gone) throw new DOMException('The folder was not found', 'NotFoundError')
  }

  constructor(name: string, files: Record<string, string> = {}) {
    this.name = name
    for (const [file, text] of Object.entries(files)) this.setEntry(file, text)
  }

  /** Test helper: someone else writes a file (Claude, a script). `path` may have folders in it. */
  externalWrite(path: string, text: string): void {
    this.setEntry(path, text)
  }

  /** Test helper: someone else deletes a file. */
  externalDelete(path: string): void {
    const { folder, name } = this.locate(path)
    folder.files.delete(name)
  }

  /** Test helper: each text replaces the file just after it is next opened, before what was opened can be read. */
  replaceWhileRead(path: string, ...texts: string[]): void {
    const { folder, name } = this.locate(path)
    folder.replacing.set(name, texts)
  }

  /** Test helper: the next `times` looks for a file don't find it, as while it is being replaced. */
  missingFor(path: string, times = 1): void {
    const { folder, name } = this.locate(path)
    folder.missing.set(name, times)
  }

  replaceIfAsked(file: string): void {
    const text = this.replacing.get(file)?.shift()
    if (text !== undefined) this.setEntry(file, text)
  }

  entryOf(file: string): Entry | undefined {
    return this.files.get(file)
  }

  setEntry(path: string, text: string): void {
    const { folder, name } = this.locate(path)
    folder.files.set(name, { text, lastModified: nextTime() })
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FakeDirectoryHandle> {
    this.look()
    checkName(name)
    if (this.files.has(name)) throw new DOMException(`${name} is a file`, 'TypeMismatchError')
    if (!this.folders.has(name) && !options?.create) throw new DOMException(`${name} was not found`, 'NotFoundError')
    return this.folder(name)
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFileHandle> {
    this.look()
    checkName(name)
    if (this.folders.has(name)) throw new DOMException(`${name} is a folder`, 'TypeMismatchError')
    const misses = this.missing.get(name)
    if (misses) {
      this.missing.set(name, misses - 1)
      throw new DOMException(`${name} was not found`, 'NotFoundError')
    }
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException(`${name} was not found`, 'NotFoundError')
      this.setEntry(name, '')
    }
    return new FakeFileHandle(this, name)
  }

  async removeEntry(name: string): Promise<void> {
    checkName(name)
    if (!this.files.delete(name)) throw new DOMException(`${name} was not found`, 'NotFoundError')
  }

  /** Test helper: writes to these files fail when they are closed, as on a full disk. */
  readonly unwritable = new Set<string>()

  async *values(): AsyncGenerator<FakeFileHandle | FakeDirectoryHandle> {
    this.look()
    for (const name of [...this.files.keys()]) yield new FakeFileHandle(this, name)
    yield* this.folders.values()
  }

  async queryPermission(descriptor?: unknown): Promise<Permission> {
    this.queryCalls.push(descriptor)
    return this.permission
  }

  async requestPermission(descriptor?: unknown): Promise<Permission> {
    this.requestCalls.push(descriptor)
    this.permission = this.permissionAfterRequest
    return this.permission
  }

  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this
  }

  private folder(name: string): FakeDirectoryHandle {
    const found = this.folders.get(name) ?? new FakeDirectoryHandle(name)
    this.folders.set(name, found)
    return found
  }

  /** The folder a path's file belongs in (made if need be), and the file's name. */
  private locate(path: string): { folder: FakeDirectoryHandle; name: string } {
    const parts = path.split('/')
    const name = parts.pop()!
    return { folder: parts.reduce((folder: FakeDirectoryHandle, part) => folder.folder(part), this), name }
  }
}

/** The fake, typed as the real handle the code under test expects. */
export const asHandle = (dir: FakeDirectoryHandle) => dir as unknown as FileSystemDirectoryHandle
