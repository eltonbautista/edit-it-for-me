import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { serializeCuts } from '../core/cutsFile'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from '../store/FsAccessStore'
import type { ChangeKind, ProjectStore } from '../store/ProjectStore'
import { listRecents, saveRecent } from '../store/recents'
import { initialState, projectReducer } from './projectReducer'
import type { ProjectAction } from './projectReducer'
import { ProjectContext } from './useProject'
import type { ProjectApi } from './useProject'

/** How long after the last edit before cuts.txt / settings are written. */
const WRITE_DELAY_MS = 400

/** Reads that can be invalid JSON: a broken file shows as "missing" rather than crashing the app. */
const orNull = <T,>(read: Promise<T | null>) => read.catch(() => null)

export function ProjectProvider({ store: injected, children }: { store?: ProjectStore; children: ReactNode }) {
  const [state, baseDispatch] = useReducer(projectReducer, initialState)
  const [opened, setOpened] = useState<ProjectStore | null>(null)
  const store = injected ?? opened
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  // Load the folder, then watch it. The cleanup is Vue's onUnmounted: it runs when `store` changes or we unmount.
  useEffect(() => {
    if (!store) return
    let cancelled = false
    let stopWatching: (() => void) | undefined

    const onChange = async (kind: ChangeKind) => {
      let action: ProjectAction | null = null
      if (kind === 'cuts') {
        const file = await store.readCuts()
        if (file) action = { type: 'externalCuts', text: file.text, modified: file.modified }
      } else if (kind === 'summary') {
        action = { type: 'refreshed', summary: await orNull(store.readSummary()), clips: await store.listClips() }
      } else if (kind === 'settings') {
        action = { type: 'refreshed', settings: await orNull(store.readSettings()) }
      } else {
        action = { type: 'refreshed', renderUrl: (await store.getRenderUrl())?.url ?? null }
      }
      if (action && !cancelled) baseDispatch(action)
    }

    baseDispatch({ type: 'loading' })
    Promise.all([
      store.readCuts(),
      orNull(store.readSettings()),
      orNull(store.readSummary()),
      store.listClips(),
      store.getRenderUrl(),
    ])
      .then(([cuts, settings, summary, clips, render]) => {
        if (cancelled) return
        baseDispatch({ type: 'loaded', storeName: store.name, cuts, settings, summary, clips, renderUrl: render?.url ?? null })
        stopWatching = store.watch((kind) => void onChange(kind).catch(console.error))
        if (store instanceof FsAccessStore) void saveRecent(store.handle).catch(console.error)
      })
      .catch(console.error)

    return () => {
      cancelled = true
      stopWatching?.()
    }
  }, [store])

  // Save edits to cuts.txt after a pause. Never while read-only (the file has lines we can't parse)
  // or in conflict (the person has not chosen yet). Each new edit restarts the timer.
  useEffect(() => {
    if (!store || !state.dirty || state.readOnly || state.conflict) return
    const doc = state.doc
    const timer = setTimeout(() => {
      store
        .writeCuts(serializeCuts(doc))
        .then((modified) => baseDispatch({ type: 'saved', doc, modified }))
        .catch(console.error)
    }, WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.dirty, state.doc, state.readOnly, state.conflict])

  // The render's object URL is released when it is replaced or the app closes.
  useEffect(() => {
    const url = state.renderUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [state.renderUrl])

  // Settings are saved through the same pause, as a side effect of the action itself.
  const dispatch = useCallback(
    (action: ProjectAction) => {
      baseDispatch(action)
      if (action.type === 'setSettings' && store) {
        clearTimeout(settingsTimer.current)
        settingsTimer.current = setTimeout(() => store.writeSettings(action.settings).catch(console.error), WRITE_DELAY_MS)
      }
    },
    [store],
  )
  useEffect(() => () => clearTimeout(settingsTimer.current), [])

  const openFolder = useCallback(async () => {
    const next = await openProjectFolder()
    if (next) setOpened(next)
  }, [])

  const reopenRecent = useCallback(async (name: string) => {
    const recent = (await listRecents()).find((entry) => entry.name === name)
    if (!recent) return
    let result = await reopen(recent.handle)
    if (result === 'needs-permission') result = (await grantPermission(recent.handle)) ?? result
    if (result !== 'needs-permission') setOpened(result)
  }, [])

  const api = useMemo<ProjectApi>(() => ({ state, dispatch, store, openFolder, reopenRecent }), [state, dispatch, store, openFolder, reopenRecent])
  return <ProjectContext.Provider value={api}>{children}</ProjectContext.Provider>
}
