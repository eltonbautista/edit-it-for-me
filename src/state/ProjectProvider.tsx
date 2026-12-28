import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { followRename } from '../core/cameras'
import { clipName, nameOf } from '../core/clipName'
import { mediaNames } from '../core/layers'
import { lookup } from '../core/lookup'
import { messageOf } from '../core/messageOf'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Transcript } from '../core/types'
import { holdsUnsaved, switchBlockers } from '../hooks/beforeSwitch'
import { mayDropBoxes } from '../hooks/useKeptLayer'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from '../store/FsAccessStore'
import { FolderGoneError, versionFiles } from '../store/ProjectStore'
import type { ChangeKind, ProjectStore } from '../store/ProjectStore'
import { saveRecent } from '../store/recents'
import type { Recent } from '../store/recents'
import { initialState, projectReducer } from './projectReducer'
import type { ProjectAction, ProjectState } from './projectReducer'
import { Saver, attempt } from './Saver'
import { ProjectContext } from './useProject'
import type { ProjectApi } from './useProject'

/** How long after the last edit before cuts.txt, settings or a transcript are written. */
const WRITE_DELAY_MS = 400
/** reel.mp4 is shown only once it has stopped changing for this long (ffmpeg writes it bit by bit). */
const RENDER_SETTLE_MS = 1500
/** How often the folder is checked for added or removed clips (also checked when the window gets focus). */
const CLIPS_CHECK_MS = 5000

/** Inputs where the browser's own undo, of the typing, must keep working. */
const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color'].includes(target.type))

/** A recording belongs to the folder and version it was started in, so they stay open until it is saved. */
const BLOCKED = 'Stop the recording first: it is being saved into the folder and version that are open.'

/**
 * The other versions' cameras are known by speaker names too, so they follow a rename. Gives the settings files that
 * could not be changed.
 */
async function renameElsewhere(root: ProjectStore, open: string | null, before: Transcript, after: Transcript): Promise<string[]> {
  const left: string[] = []
  for (const name of [null, ...(await root.listShorts())]) {
    if (name === open) continue
    try {
      const other = name === null ? root : root.forShort(name)
      const settings = await other.readSettings()
      if (!settings) continue
      const angles = followRename(settings.angles, before, after)
      if (angles !== settings.angles) await other.writeSettings({ ...settings, angles })
    } catch {
      left.push(versionFiles(name).settings)
    }
  }
  return left
}

export function ProjectProvider({ store: injected, children }: { store?: ProjectStore; children: ReactNode }) {
  const [state, baseDispatch] = useReducer(projectReducer, initialState)
  const [opened, setOpened] = useState<ProjectStore | null>(null)
  /** The short that is open, of the folder that is. */
  const [short, setShort] = useState<string | null>(null)
  const root = injected ?? opened
  // the store of the open version: switching version is switching store
  const store = useMemo(() => (root && short !== null ? root.forShort(short) : root), [root, short])
  const focusVersionRef = useRef(false)
  const switching = useRef(false)
  // The latest store and state, for async work that finishes later (a write, a folder switch).
  const currentStore = useRef(store)
  const latest = useRef(state)
  /** What writes the loaded version; null while one is opening. */
  const saver = useRef<Saver | null>(null)
  useEffect(() => {
    currentStore.current = store
    latest.current = state
  })

  /** The clips in the folder, and those the cuts name in its subfolders. */
  const listClips = useCallback((from: ProjectStore) => from.listClips(latest.current.doc.cuts.map((cut) => cut.file)), [])
  /** What can be B-roll in the folder, and what the layers name in its subfolders. */
  const listMedia = useCallback((from: ProjectStore) => {
    const { layers, settings } = latest.current
    return from.listMedia([...mediaNames(layers), ...(settings.background ? [settings.background] : [])])
  }, [])

  // Load the folder, then watch it. The cleanup is Vue's onUnmounted: it runs when `store` changes or we unmount.
  useEffect(() => {
    if (!store) return
    let cancelled = false
    let stopWatching: (() => void) | undefined
    let renderTimer: ReturnType<typeof setTimeout> | undefined
    let clipsTimer: ReturnType<typeof setInterval> | undefined

    const dispatchLive = (action: ProjectAction) => {
      if (!cancelled) baseDispatch(action)
    }

    const refreshRender = () => {
      clearTimeout(renderTimer)
      renderTimer = setTimeout(() => {
        store
          .getRenderUrl()
          .then((render) => {
            if (cancelled) {
              if (render) URL.revokeObjectURL(render.url)
              return
            }
            baseDispatch({ type: 'refreshed', renderUrl: render?.url ?? null })
          })
          .catch(console.error)
      }, RENDER_SETTLE_MS)
    }

    const refreshClips = () => {
      Promise.all([listClips(store), listMedia(store), store.listShorts()]).then(
        ([clips, media, shorts]) => dispatchLive({ type: 'refreshed', clips, media, shorts }),
        () => {},
      )
    }

    const onChange = async (kind: ChangeKind) => {
      if (kind === 'cuts') {
        const file = await store.readCuts()
        if (file && saver.current?.isEcho('cuts', file.text)) return // our own write, seen before the store answered
        saver.current?.found('cuts', file?.modified ?? null)
        dispatchLive({ type: 'externalCuts', text: file?.text ?? '', modified: file?.modified ?? null })
      } else if (kind === 'layers') {
        const { value, error } = await attempt(store.readLayers())
        if (value && saver.current?.isEcho('layers', JSON.stringify(value.layers))) return
        if (!error) saver.current?.found('layers', value?.modified ?? null)
        dispatchLive(error ? { type: 'externalLayers', error } : { type: 'externalLayers', read: value })
      } else if (kind === 'summary') {
        const summary = await attempt(store.readSummary())
        dispatchLive({ type: 'refreshed', summary: summary.value, summaryError: summary.error, clips: await listClips(store) })
      } else if (kind === 'settings') {
        const settings = await attempt(store.readSettings())
        dispatchLive({ type: 'refreshed', settings: settings.value, settingsError: settings.error })
        saver.current?.settingsReplaced()
      } else if (kind === 'status') {
        dispatchLive({ type: 'refreshed', status: await store.readStatus() })
      } else {
        refreshRender()
      }
    }

    baseDispatch({ type: 'loading' })
    Promise.all([store.readCuts(), attempt(store.readSettings()), attempt(store.readSummary()), store.listClips(), store.getRenderUrl(), store.readStatus(), attempt(store.readLayers()), store.listMedia(), store.listShorts()])
      .then(([cuts, settings, summary, clips, render, status, layers, media, shorts]) => {
        if (cancelled) {
          if (render) URL.revokeObjectURL(render.url)
          return
        }
        saver.current = new Saver(store, dispatchLive, WRITE_DELAY_MS)
        baseDispatch({
          type: 'loaded',
          storeName: store.name,
          version: store.short,
          shorts,
          cuts,
          settings: settings.value,
          summary: summary.value,
          clips,
          media,
          renderUrl: render?.url ?? null,
          status,
          settingsError: settings.error,
          summaryError: summary.error,
          layers: layers.value,
          layersError: layers.error,
        })
        // Tell the watcher which cuts.txt we read, so a rewrite that landed right after that read is reported.
        // status "null" makes the first poll read status.json again, in case the render finished since we read it.
        const known = { cuts: cuts?.modified ?? null, status: null, ...(!layers.error && { layers: layers.value?.modified ?? null }) }
        const failed = (error: unknown) =>
          error instanceof FolderGoneError ? dispatchLive({ type: 'openFailed', message: error.message }) : console.error(error)
        stopWatching = store.watch((kind) => void onChange(kind).catch(failed), undefined, known)
        clipsTimer = setInterval(refreshClips, CLIPS_CHECK_MS)
        window.addEventListener('focus', refreshClips)
        if (store instanceof FsAccessStore) void saveRecent(store.handle).catch(console.error)
      })
      .catch((error: unknown) => dispatchLive({ type: 'openFailed', message: messageOf(error) }))

    return () => {
      cancelled = true
      saver.current = null // a switch has written what was waiting; a timer still running writes all the same
      stopWatching?.()
      clearTimeout(renderTimer)
      clearInterval(clipsTimer)
      window.removeEventListener('focus', refreshClips)
    }
  }, [store, listClips, listMedia])

  // A clip or B-roll in a subfolder is only looked for by name, so it is looked for when another one is named.
  const nested = useMemo(
    () =>
      [...new Set([...state.doc.cuts.map((cut) => nameOf(cut.file)), ...mediaNames(state.layers), nameOf(state.settings.background ?? '')].filter((name) => name.includes('/')))]
        .sort()
        .join('\n'),
    [state.doc.cuts, state.layers, state.settings.background],
  )
  useEffect(() => {
    if (!store || !nested || state.phase !== 'ready') return
    Promise.all([listClips(store), listMedia(store)]).then(([clips, media]) => {
      if (currentStore.current === store) baseDispatch({ type: 'refreshed', clips, media })
    }, () => {})
  }, [store, state.phase, nested, listClips, listMedia])

  // Transcripts load once the project has, and again when the render command says something new (it makes them) or
  // another clip appears. One string for the names, so the effect (like a Vue watch) only runs when they change.
  const clipNames = useMemo(() => {
    const names = [...state.clips, ...state.doc.cuts.map((cut) => cut.file)].map(clipName)
    return [...new Set(names.filter((name) => name !== null))].sort().join('\n')
  }, [state.clips, state.doc.cuts])
  useEffect(() => {
    if (clipNames) saver.current?.transcripts.load(clipNames.split('\n'))
  }, [state.phase, state.status, clipNames])

  // Cmd/Ctrl+Z undoes a cut edit, with Shift redoes it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== 'z' || isTextField(event.target)) return
      event.preventDefault()
      baseDispatch({ type: event.shiftKey ? 'redo' : 'undo' })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // Save edits to cuts.txt after a pause. Never while read-only (the file has lines we can't parse), in conflict
  // (the person has not chosen yet) or after a failed save (they retry, or edit again). Each new edit restarts the timer.
  useEffect(() => {
    if (!state.dirty || state.readOnly || state.conflict || state.saveError?.what === 'cuts') return
    const doc = state.doc
    const expected = state.lastModified
    const timer = setTimeout(() => void saver.current?.cuts(doc, expected), WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.dirty, state.doc, state.readOnly, state.conflict, state.saveError, state.lastModified])

  // layers.json is saved the same way. One that can't be read is never written over.
  useEffect(() => {
    if (!state.layersDirty || state.layersError || state.layersConflict || state.layersSaveError) return
    const layers = state.layers
    const expected = state.layersModified
    const timer = setTimeout(() => void saver.current?.layers(layers, expected), WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.layersDirty, state.layers, state.layersError, state.layersConflict, state.layersSaveError, state.layersModified])

  // While anything is not on disk, closing the tab asks first.
  useEffect(
    () =>
      holdsUnsaved(() => {
        const now = latest.current
        return now.dirty || now.saveError?.what === 'cuts' || now.layersDirty || now.layersSaveError !== null || (saver.current?.unsaved ?? false)
      }),
    [],
  )

  // The render's object URL is released when it is replaced or the app closes.
  useEffect(() => {
    const url = state.renderUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [state.renderUrl])

  const dispatch = useCallback(
    (action: ProjectAction) => {
      baseDispatch(action)
      // An invalid reel.settings.json is never overwritten by a stray click: the reducer ignores the change,
      // and only "Use defaults and overwrite" (clearSettingsError) lets the next write through.
      if (action.type === 'setSettings' && !state.settingsError) saver.current?.settingsSoon(action.settings)
      if (action.type === 'clearSettingsError') saver.current?.settingsSoon(DEFAULT_SETTINGS)
      if (action.type === 'setTranscript') {
        saver.current?.transcripts.save(action.transcript)
        // a camera is known by its speaker's name, so it follows when that is changed in the main clip
        const { settings, transcripts, settingsError } = latest.current
        const before = lookup(transcripts, action.transcript.clip)
        const angles = before && !settingsError ? followRename(settings.angles, before, action.transcript) : settings.angles
        if (angles !== settings.angles) {
          baseDispatch({ type: 'setSettings', settings: { ...settings, angles } })
          saver.current?.settingsSoon({ ...settings, angles })
        }
        const renamed = before?.words.some((word, i) => word.speaker !== action.transcript.words[i]?.speaker)
        if (before && renamed && root && store) {
          saver.current?.afterSettings(async () => {
            const left = await renameElsewhere(root, store.short, before, action.transcript)
            if (left.length === 0 || currentStore.current !== store) return
            const message = `the cameras in ${left.join(', ')} did not follow the new name`
            baseDispatch({ type: 'saveFailed', what: 'settings', message })
          })
        }
      }
      // a failed cuts.txt is written again by its own effect, once the notice is gone
      if (action.type === 'retrySave' && state.saveError?.what === 'transcript') void saver.current?.transcripts.flush()
    },
    [state.settingsError, state.saveError, root, store],
  )
  useEffect(() => () => saver.current?.stop(), [])

  /**
   * Writes everything that is not on disk, and again for what is edited meanwhile, before something else is opened.
   * Gives what could not be written.
   */
  const saveAll = useCallback(async (): Promise<string[]> => {
    const writer = saver.current
    if (!writer) return []
    let written: ProjectState
    let problems: string[]
    do {
      written = latest.current
      problems = await writer.all(written)
    } while (problems.length === 0 && (latest.current.doc !== written.doc || latest.current.layers !== written.layers || writer.unsaved))
    return problems
  }, [])

  /** True, having said why, while nothing else may be opened. */
  const blocked = useCallback(() => {
    if (switchBlockers.size === 0) return false
    baseDispatch({ type: 'openFailed', message: BLOCKED })
    return true
  }, [])

  /** Another folder may be opened over work that can't be written, when the person says to lose it. */
  const switchTo = useCallback(
    async (next: ProjectStore) => {
      if (switching.current || blocked() || !mayDropBoxes()) return
      switching.current = true
      try {
        const problems = await saveAll()
        const from = currentStore.current?.name
        if (problems.length > 0 && !window.confirm(`Not everything in ${from} is saved. ${problems.join(' ')} Open the other folder anyway and lose it?`)) return
        setShort(null)
        setOpened(next)
      } finally {
        switching.current = false
      }
    },
    [blocked, saveAll],
  )

  const openFolder = useCallback(async () => {
    if (blocked()) return
    try {
      const next = await openProjectFolder()
      if (next) await switchTo(next)
    } catch (error) {
      baseDispatch({ type: 'openFailed', message: messageOf(error) })
    }
  }, [blocked, switchTo])

  const reopenRecent = useCallback(
    async (recent: Omit<Recent, 'id'>) => {
      try {
        // already open, unless it failed to: then clicking it again is another try
        if (state.phase === 'ready' && store instanceof FsAccessStore && (await store.handle.isSameEntry(recent.handle))) return
        let result = await reopen(recent.handle)
        if (result === 'needs-permission') result = (await grantPermission(recent.handle)) ?? result
        if (result === 'needs-permission') {
          baseDispatch({ type: 'openFailed', message: `Access to "${recent.name}" was not allowed, so it can't be opened.` })
          return
        }
        await switchTo(result)
      } catch (error) {
        baseDispatch({ type: 'openFailed', message: messageOf(error) })
      }
    },
    [store, state.phase, switchTo],
  )

  // Unlike opening another folder there is no "lose it anyway": the version stays, and says why.
  const openVersion = useCallback(
    async (name: string | null) => {
      const current = currentStore.current
      if (!current || !root || switching.current || name === current.short || blocked() || !mayDropBoxes()) return
      switching.current = true
      try {
        const gone = name !== null && !(await root.listShorts()).includes(name)
        const problems = await saveAll() // last, so that nothing is edited between it and the switch
        if (gone) problems.push(`shorts/${name}.txt is not there any more.`)
        if (currentStore.current !== current) return // another folder was opened meanwhile
        if (problems.length > 0) {
          const still = current.short === null ? 'the main video' : `"${current.short}"`
          baseDispatch({ type: 'openFailed', message: `Still on ${still}. ${problems.join(' ')}` })
          return
        }
        focusVersionRef.current = true
        baseDispatch({ type: 'loading' }) // now, so that nothing of this version is ever written to the next one's files
        setShort(name)
      } catch (error) {
        baseDispatch({ type: 'openFailed', message: messageOf(error) })
      } finally {
        switching.current = false
      }
    },
    [root, blocked, saveAll],
  )

  const api = useMemo<ProjectApi>(
    () => ({ state, dispatch, store, openFolder, reopenRecent, openVersion, focusVersionRef }),
    [state, dispatch, store, openFolder, reopenRecent, openVersion],
  )
  return <ProjectContext.Provider value={api}>{children}</ProjectContext.Provider>
}
