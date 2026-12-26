import { nameKey, SHORTS_FOLDER, shortNameProblem, shortNames } from '../core/shorts'
import type { ReelSettings } from '../core/types'
import { parseSettings } from './parse'
import { versionFiles } from './ProjectStore'

/** How a store reaches shorts/. */
export interface ShortFolder {
  /** The names of the files in it; none when there is no such folder. */
  list(): Promise<string[]>
  /** Creates or overwrites a file, given as a "/" path from the project folder. */
  write(path: string, text: string): Promise<unknown>
  remove(path: string): Promise<void>
}

/**
 * The rules for making a short, which both stores follow: nothing that is there is written over, and when one of its
 * two files can't be written neither is left behind.
 */
export async function writeShort(folder: ShortFolder, name: string, cuts: string, settings: ReelSettings): Promise<void> {
  const there = await folder.list()
  const problem = shortNameProblem(name, shortNames(there))
  if (problem) throw new Error(problem)
  const files = versionFiles(name)
  // a render left from an earlier short of the name would be shown as this one's
  const paths = [files.settings, files.cuts, files.render]
  const taken = there.find((file) => paths.some((path) => nameKey(path) === nameKey(`${SHORTS_FOLDER}/${file}`)))
  if (taken) throw new Error(`${SHORTS_FOLDER}/${taken} is already there. Choose another name, or delete that file.`)
  const text = JSON.stringify(settings, null, 2) + '\n'
  parseSettings(text) // never write what would not be read back

  try {
    await folder.write(files.settings, text)
    await folder.write(files.cuts, cuts) // last: a cut list is what makes it a short
  } catch (error) {
    for (const path of [files.cuts, files.settings]) await folder.remove(path).catch(() => {})
    throw error
  }
}
