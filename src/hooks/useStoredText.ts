import { useCallback, useState } from 'react'

/** Text kept in localStorage under `key`: like a Vue ref that survives a reload. Falls back to memory if storage is blocked. */
export function useStoredText(key: string): [string, (value: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  })
  const update = useCallback(
    (next: string) => {
      setValue(next)
      try {
        localStorage.setItem(key, next)
      } catch {
        // storage blocked: the value just lasts until the page closes
      }
    },
    [key],
  )
  return [value, update]
}
