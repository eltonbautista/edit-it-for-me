import { useEffect, useState } from 'react'
import { useProject } from '../state/useProject'

/**
 * An object URL for a clip in the open folder, or null while it loads or when there is none.
 * A custom hook is a Vue composable: a function that calls hooks (useState/useEffect, like ref/onMounted) and
 * returns reactive state. The effect's cleanup revokes the URL, like onUnmounted, and also runs when `file` changes.
 */
export function useClipUrl(file: string | null, onMissing?: (file: string) => void): string | null {
  const { store } = useProject()
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!store || !file) return
    let cancelled = false
    let created: string | null = null
    store
      .getClipUrl(file)
      .then((next) => {
        if (cancelled) {
          if (next) URL.revokeObjectURL(next) // the answer arrived after we stopped caring
          return
        }
        if (!next) onMissing?.(file)
        created = next
        setUrl(next)
      })
      .catch(() => {
        if (!cancelled) onMissing?.(file)
      })
    return () => {
      cancelled = true
      setUrl(null)
      if (created) URL.revokeObjectURL(created)
    }
  }, [store, file, onMissing])

  return file ? url : null
}
