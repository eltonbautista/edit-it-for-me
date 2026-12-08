/**
 * A tiny in-memory stand-in for the browser's FileSystemDirectoryHandle (flat folder, text files),
 * covering exactly what FsAccessStore may use. Test code only.
 */
type Permission = 'granted' | 'prompt' | 'denied'
interface Entry {
  text: string
  lastModified: number
}

let clock = 1000
const nextTime = () => (clock += 10)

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
    return new File([entry.text], this.name, { lastModified: entry.lastModified })
  }

  /** Like the real thing, nothing changes on disk until close(). */
  async createWritable() {
    let buffer = ''
    return {
      write: async (data: string | Blob) => {
        buffer += typeof data === 'string' ? data : await data.text()
      },
      close: async () => {
        this.dir.setEntry(this.name, buffer)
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

  constructor(name: string, files: Record<string, string> = {}) {
    this.name = name
    for (const [file, text] of Object.entries(files)) this.setEntry(file, text)
  }

  /** Test helper: someone else writes a file (Claude, a script). */
  externalWrite(file: string, text: string): void {
    this.setEntry(file, text)
  }

  /** Test helper: someone else deletes a file. */
  externalDelete(file: string): void {
    this.files.delete(file)
  }

  entryOf(file: string): Entry | undefined {
    return this.files.get(file)
  }

  setEntry(file: string, text: string): void {
    this.files.set(file, { text, lastModified: nextTime() })
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FakeFileHandle> {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException(`${name} was not found`, 'NotFoundError')
      this.setEntry(name, '')
    }
    return new FakeFileHandle(this, name)
  }

  async *values(): AsyncGenerator<FakeFileHandle> {
    for (const name of [...this.files.keys()]) yield new FakeFileHandle(this, name)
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
}

/** The fake, typed as the real handle the code under test expects. */
export const asHandle = (dir: FakeDirectoryHandle) => dir as unknown as FileSystemDirectoryHandle
