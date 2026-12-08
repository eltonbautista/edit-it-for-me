import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { serializeCuts } from '../core/cutsFile'
import { DEFAULT_SETTINGS } from '../core/types'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from '../store/FsAccessStore'
import { WriteConflictError } from '../store/ProjectStore'
import type { ChangeKind, ProjectStore } from '../store/ProjectStore'
import { listRecents, saveRecent } from '../store/recents'
import { initialState, projectReducer } from './projectReducer'
import type { ProjectAction } from './projectReducer'
import { ProjectContext } from './useProject'
import type { ProjectApi } from './useProject'

/** How long after the last edit before cuts.txt / settings are written. */
const WRITE_DELAY_MS = 400

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** A read that may find an invalid file: gives the value, or the reason it could not be read. Never throws. */
async function attempt<T>(read: Promise<T | null>): Promise<{ value: T | null; error: string | null }> {
  try {
    return { value: await read, error: null }
  } catch (error) {
    return { value: null, error: messageOf(error) }
  }
}

export function ProjectProvider({ store: injected, children }: { store?: ProjectStore; children: ReactNode }) {
  const [state, baseDispatch] = useReducer(projectReducer, initialState)
  const [opened, setOpened] = useState<ProjectStore | null>(null)
  const store = injected ?? opened
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // The store in use right now. A write that finishes after another folder was opened must not touch the new state.
  const currentStore = useRef(store)
  useEffect(() => {
    currentStore.current = store
  }, [store])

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
        const summary = await attempt(store.readSummary())
        action = { type: 'refreshed', summary: summary.value, summaryError: summary.error, clips: await store.listClips() }
      } else if (kind === 'settings') {
        const settings = await attempt(store.readSettings())
        action = { type: 'refreshed', settings: settings.value, settingsError: settings.error }
      } else {
        action = { type: 'refreshed', renderUrl: (await store.getRenderUrl())?.url ?? null }
      }
      if (action && !cancelled) baseDispatch(action)
    }

    baseDispatch({ type: 'loading' })
    Promise.all([store.readCuts(), attempt(store.readSettings()), attempt(store.readSummary()), store.listClips(), store.getRenderUrl()])
      .then(([cuts, settings, summary, clips, render]) => {
        if (cancelled) return
        baseDispatch({
          type: 'loaded',
          storeName: store.name,
          cuts,
          settings: settings.value,
          summary: summary.value,
          clips,
          renderUrl: render?.url ?? null,
          settingsError: settings.error,
          summaryError: summary.error,
        })
        // Tell the watcher which cuts.txt we read, so a rewrite that landed right after that read is reported.
        stopWatching = store.watch((kind) => void onChange(kind).catch(console.error), undefined, { cuts: cuts?.modified ?? null })
        if (store instanceof FsAccessStore) void saveRecent(store.handle).catch(console.error)
      })
      .catch(console.error)

    return () => {
      cancelled = true
      stopWatching?.()
    }
  }, [store])

  // Save edits to cuts.txt after a pause. Never while read-only (the file has lines we can't parse), in conflict
  // (the person has not chosen yet) or after a failed save (they retry, or edit again). Each new edit restarts the timer.
  useEffect(() => {
    if (!store || !state.dirty || state.readOnly || state.conflict || state.saveError?.what === 'cuts') return
    const doc = state.doc
    const timer = setTimeout(() => {
      store
        // Passing the version we last saw makes the store refuse to overwrite a cuts.txt someone else changed since.
        .writeCuts(serializeCuts(doc), state.lastModified)
        .then((modified) => {
          if (currentStore.current === store) baseDispatch({ type: 'saved', doc, modified })
        })
        .catch(async (error: unknown) => {
          if (currentStore.current !== store) return
          if (error instanceof WriteConflictError) {
            const disk = await store.readCuts().catch(() => null)
            if (disk && currentStore.current === store) baseDispatch({ type: 'externalCuts', text: disk.text, modified: disk.modified })
            return
          }
          baseDispatch({ type: 'saveFailed', what: 'cuts', message: messageOf(error) })
        })
    }, WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.dirty, state.doc, state.readOnly, state.conflict, state.saveError, state.lastModified])

  // While there is anything unsaved, closing the tab asks first.
  const unsaved = state.dirty || state.saveError !== null
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // The render's object URL is released when it is replaced or the app closes.
  useEffect(() => {
    const url = state.renderUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [state.renderUrl])

  // Settings are saved through the same pause, as a side effect of the action itself.
  const writeSettingsSoon = useCallback(
    (settings: typeof DEFAULT_SETTINGS) => {
      if (!store) return
      clearTimeout(settingsTimer.current)
      settingsTimer.current = setTimeout(() => {
        store.writeSettings(settings).catch((error: unknown) => {
          if (currentStore.current === store) baseDispatch({ type: 'saveFailed', what: 'settings', message: messageOf(error) })
        })
      }, WRITE_DELAY_MS)
    },
    [store],
  )
  const dispatch = useCallback(
    (action: ProjectAction) => {
      baseDispatch(action)
      // An invalid reel.settings.json is never overwritten by a stray click: the reducer ignores the change,
      // and only "Use defaults and overwrite" (clearSettingsError) lets the next write through.
      if (action.type === 'setSettings' && !state.settingsError) writeSettingsSoon(action.settings)
      if (action.type === 'clearSettingsError') writeSettingsSoon(DEFAULT_SETTINGS)
    },
    [writeSettingsSoon, state.settingsError],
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
