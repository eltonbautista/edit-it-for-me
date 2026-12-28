import { DEFAULT_SETTINGS } from '../core/types'
import type { ReelSettings } from '../core/types'
import { parseSettings } from './parse'

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * reel.settings.json, which others write too (Claude, an editor). Only the settings the app changed are written into
 * it, so a change made to the rest meanwhile stays, and so does a setting the app doesn't know.
 */
export class SettingsFile {
  /** The settings as the app last read or wrote them: what differs from these is what it has changed. */
  private held = DEFAULT_SETTINGS
  /** The file as the app last found it not valid: the one it can then be told to write over. */
  private broken: string | null = null

  /** The file's text (null: there is none) as settings. Throws when it is not valid. */
  read(text: string | null): ReelSettings | null {
    try {
      const settings = text === null ? null : parseSettings(text)
      this.held = settings ?? DEFAULT_SETTINGS
      this.broken = null
      return settings
    } catch (error) {
      this.broken = text
      throw error
    }
  }

  /**
   * What to write for `settings`, given what the file holds now. `all`: the app then holds all the file does, and
   * otherwise it has to read it again. Throws rather than write over a file that has just stopped being valid.
   */
  merge(text: string | null, settings: ReelSettings): { text: string; all: boolean } {
    const over = text === null || text === this.broken
    if (!over) parseSettings(text)
    const data: Record<string, unknown> = over ? { ...settings } : JSON.parse(text)
    for (const key of Object.keys(settings) as (keyof ReelSettings)[]) {
      if (!same(settings[key], this.held[key])) data[key] = settings[key]
    }
    const merged = JSON.stringify(data, null, 2) + '\n'
    const holds = parseSettings(merged)
    return { text: merged, all: (Object.keys(holds) as (keyof ReelSettings)[]).every((key) => same(holds[key], settings[key])) }
  }

  /** The text from merge() is on disk. */
  wrote(settings: ReelSettings): void {
    this.held = settings
    this.broken = null
  }
}
