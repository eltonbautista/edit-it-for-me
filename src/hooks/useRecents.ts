import { useEffect, useState } from 'react'
import { forgetRecent, listRecents } from '../store/recents'
import type { Recent } from '../store/recents'

/**
 * The recent folders and how to take one off the list. A custom hook is Vue's composable. They are read again when
 * `key` changes, like a watch source.
 */
export function useRecents(key?: string) {
  const [recents, setRecents] = useState<Recent[]>([])
  const [removed, setRemoved] = useState('')

  useEffect(() => {
    let cancelled = false
    listRecents().then((list) => !cancelled && setRecents(list)).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [key])

  const remove = async (recent: Recent) => {
    try {
      await forgetRecent(recent.id)
      setRecents(await listRecents())
      setRemoved(`Removed ${recent.name} from this list. Nothing in the folder was deleted.`)
    } catch {
      // the browser's storage can't be written: the row stays, which says so
    }
  }

  return { recents, removed, remove }
}
