import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { followRename } from '../core/cameras'
import { clipName, nameOf } from '../core/clipName'
import { serializeCuts } from '../core/cutsFile'
import { mediaNames } from '../core/layers'
import { lookup } from '../core/lookup'
import { DEFAULT_SETTINGS } from '../core/types'
import type { CutsDoc, Layer, ReelSettings, Transcript } from '../core/types'
import { beforeSwitch, switchBlockers } from '../hooks/beforeSwitch'
import { mayDropBoxes } from '../hooks/useKeptLayer'
import { FsAccessStore, grantPermission, openProjectFolder, reopen } from '../store/FsAccessStore'
import { WriteConflictError, versionFiles } from '../store/ProjectStore'
import type { ChangeKind, ProjectStore } from '../store/ProjectStore'
import { saveRecent } from '../store/recents'
import type { Recent } from '../store/recents'
import { initialState, projectReducer } from './projectReducer'
import type { ProjectAction } from './projectReducer'
import { TranscriptSync } from './transcriptSync'
import { ProjectContext } from './useProject'
import type { ProjectApi } from './useProject'

/** How long after the last edit before cuts.txt, settings or a transcript are written. */
const WRITE_DELAY_MS = 400
/** reel.mp4 is shown only once it has stopped changing for this long (ffmpeg writes it bit by bit). */
const RENDER_SETTLE_MS = 1500
/** How often the folder is checked for added or removed clips (also checked when the window gets focus). */
const CLIPS_CHECK_MS = 5000

/** The message of an Error or DOMException (jsdom's DOMException is not an Error), or the value as text. */
const messageOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error)

/** Inputs where the browser's own undo, of the typing, must keep working. */
const isTextField = (target: EventTarget | null) =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color'].includes(target.type))

/** A read that may find an invalid file: gives the value, or the reason it could not be read. Never throws. */
async function attempt<T>(read: Promise<T | null>): Promise<{ value: T | null; error: string | null }> {
  try {
    return { value: await read, error: null }
  } catch (error) {
    return { value: null, error: messageOf(error) }
  }
}

/** A recording belongs to the folder and version it was started in, so they stay open until it is saved. */
const BLOCKED = 'Stop the recording first: it is being saved into the folder and version that are open.'

/** A write of cuts.txt or layers.json that has not answered yet. */
interface Flying {
  store: ProjectStore
  what: object
  done: Promise<number>
}

/**
 * Writes a file that is refused when it has changed. A write of the same content that is under way is shared, and one
 * of earlier content is waited for, so that the app's own writes are never taken for someone else's.
 */
function writeOnce(
  flying: { current: Flying | null }, store: ProjectStore, what: object, expected: number | null,
  write: (expected: number | null) => Promise<number>,
): Promise<number> {
  const before = flying.current?.store === store ? flying.current : null
  if (before?.what === what) return before.done
  const done = before ? before.done.catch(() => expected).then(write) : write(expected)
  const mine = { store, what, done }
  flying.current = mine
  const over = () => {
    if (flying.current === mine) flying.current = null
  }
  done.then(over, over)
  return done
}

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
  const writingCutsNow = useRef<Flying | null>(null)
  const writingLayersNow = useRef<Flying | null>(null)
  /** Settings changed here and not known to be on disk; and the last write of them. */
  const unsavedSettings = useRef<ReelSettings | null>(null)
  const settingsWrite = useRef<Promise<unknown>>(Promise.resolve())
  const settingsTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const settingsPending = useRef(false)
  /** Text of the cuts.txt write in flight: seeing it on disk before the write answers is our own echo, not a change. */
  const writing = useRef<string | null>(null)
  /** The same for the layers being written, as JSON. */
  const writingLayers = useRef<string | null>(null)
  // The latest store and state, for async work that finishes later (a write, a folder switch).
  const currentStore = useRef(store)
  const latest = useRef(state)
  /** The loaded folder's transcripts; null while a folder is opening. */
  const transcriptSync = useRef<TranscriptSync | null>(null)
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
        if (file && file.text === writing.current) return // our own write, seen before the store answered
        dispatchLive({ type: 'externalCuts', text: file?.text ?? '', modified: file?.modified ?? null })
      } else if (kind === 'layers') {
        const { value, error } = await attempt(store.readLayers())
        if (value && JSON.stringify(value.layers) === writingLayers.current) return
        dispatchLive(error ? { type: 'externalLayers', error } : { type: 'externalLayers', read: value })
      } else if (kind === 'summary') {
        const summary = await attempt(store.readSummary())
        dispatchLive({ type: 'refreshed', summary: summary.value, summaryError: summary.error, clips: await listClips(store) })
      } else if (kind === 'settings') {
        const settings = await attempt(store.readSettings())
        dispatchLive({ type: 'refreshed', settings: settings.value, settingsError: settings.error })
        unsavedSettings.current = null
        if (settingsPending.current) {
          // The file changed under an options change we had not written yet: the file wins, and we say so.
          clearTimeout(settingsTimer.current)
          settingsPending.current = false
          const file = versionFiles(store.short).settings
          dispatchLive({ type: 'saveFailed', what: 'settings', message: `${file} changed on disk, so your last change was not saved` })
        }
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
        transcriptSync.current = new TranscriptSync(store, dispatchLive, WRITE_DELAY_MS)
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
        stopWatching = store.watch((kind) => void onChange(kind).catch(console.error), undefined, known)
        clipsTimer = setInterval(refreshClips, CLIPS_CHECK_MS)
        window.addEventListener('focus', refreshClips)
        if (store instanceof FsAccessStore) void saveRecent(store.handle).catch(console.error)
      })
      .catch((error: unknown) => dispatchLive({ type: 'openFailed', message: messageOf(error) }))

    return () => {
      cancelled = true
      transcriptSync.current = null // switchTo has written what was waiting; a timer still running writes all the same
      unsavedSettings.current = null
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
    if (clipNames) transcriptSync.current?.load(clipNames.split('\n'))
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
    if (!store || !state.dirty || state.readOnly || state.conflict || state.saveError?.what === 'cuts') return
    const doc = state.doc
    const expected = state.lastModified
    const timer = setTimeout(() => {
      const text = serializeCuts(doc)
      writing.current = text
      // Passing the version we last saw makes the store refuse to overwrite a cuts.txt someone else changed since.
      writeOnce(writingCutsNow, store, doc, expected, (from) => store.writeCuts(text, from))
        .then((modified) => {
          if (currentStore.current === store) baseDispatch({ type: 'saved', doc, modified })
        })
        .catch(async (error: unknown) => {
          if (currentStore.current !== store) return
          if (error instanceof WriteConflictError) {
            // A read that fails says nothing about what is in the file, so the edit on screen is not touched.
            try {
              const disk = await store.readCuts()
              if (currentStore.current === store) {
                baseDispatch({ type: 'externalCuts', text: disk?.text ?? '', modified: disk?.modified ?? null })
              }
            } catch (unread) {
              if (currentStore.current === store) {
                baseDispatch({ type: 'saveFailed', what: 'cuts', message: `it changed on disk and can't be read (${messageOf(unread)})` })
              }
            }
            return
          }
          baseDispatch({ type: 'saveFailed', what: 'cuts', message: messageOf(error) })
        })
        .finally(() => {
          if (writing.current === text) writing.current = null
        })
    }, WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.dirty, state.doc, state.readOnly, state.conflict, state.saveError, state.lastModified])

  // layers.json is saved the same way. One that can't be read is never written over.
  useEffect(() => {
    if (!store || !state.layersDirty || state.layersError || state.layersConflict || state.layersSaveError) return
    const layers = state.layers
    const expected = state.layersModified
    const timer = setTimeout(() => {
      const text = JSON.stringify(layers)
      writingLayers.current = text
      writeOnce(writingLayersNow, store, layers, expected, (from) => store.writeLayers(layers, from))
        .then((modified) => {
          if (currentStore.current === store) baseDispatch({ type: 'layersSaved', layers, modified })
        })
        .catch(async (error: unknown) => {
          if (currentStore.current !== store) return
          if (!(error instanceof WriteConflictError)) return baseDispatch({ type: 'saveFailed', what: 'layers', message: messageOf(error) })
          const { value, error: unread } = await attempt(store.readLayers())
          if (currentStore.current !== store) return
          baseDispatch(unread ? { type: 'externalLayers', error: unread } : { type: 'externalLayers', read: value })
        })
        .finally(() => {
          if (writingLayers.current === text) writingLayers.current = null
        })
    }, WRITE_DELAY_MS)
    return () => clearTimeout(timer)
  }, [store, state.layersDirty, state.layers, state.layersError, state.layersConflict, state.layersSaveError, state.layersModified])

  // While cuts.txt or layers.json has anything unsaved, closing the tab asks first. (A settings notice does not hold
  // anything back.)
  const unsaved = state.dirty || state.saveError?.what === 'cuts' || state.layersDirty || state.layersSaveError !== null
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  // The same for transcript corrections that are waiting to be written, or could not be.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (transcriptSync.current?.pending) event.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  // The render's object URL is released when it is replaced or the app closes.
  useEffect(() => {
    const url = state.renderUrl
    return () => {
      if (url) URL.revokeObjectURL(url)
    }
  }, [state.renderUrl])

  const writeSettings = useCallback((to: ProjectStore, settings: ReelSettings) => {
    const write = settingsWrite.current.then(async () => {
      await to.writeSettings(settings)
      if (unsavedSettings.current === settings) unsavedSettings.current = null
    })
    settingsWrite.current = write.catch(() => {})
    return write
  }, [])

  // Settings are saved through the same pause, as a side effect of the action itself.
  const writeSettingsSoon = useCallback(
    (settings: ReelSettings) => {
      if (!store) return
      clearTimeout(settingsTimer.current)
      settingsPending.current = true
      unsavedSettings.current = settings
      settingsTimer.current = setTimeout(() => {
        settingsPending.current = false
        writeSettings(store, settings).catch((error: unknown) => {
          if (currentStore.current === store) baseDispatch({ type: 'saveFailed', what: 'settings', message: messageOf(error) })
        })
      }, WRITE_DELAY_MS)
    },
    [store, writeSettings],
  )
  const dispatch = useCallback(
    (action: ProjectAction) => {
      baseDispatch(action)
      // An invalid reel.settings.json is never overwritten by a stray click: the reducer ignores the change,
      // and only "Use defaults and overwrite" (clearSettingsError) lets the next write through.
      if (action.type === 'setSettings' && !state.settingsError) writeSettingsSoon(action.settings)
      if (action.type === 'clearSettingsError') writeSettingsSoon(DEFAULT_SETTINGS)
      if (action.type === 'setTranscript') {
        transcriptSync.current?.save(action.transcript)
        // a camera is known by its speaker's name, so it follows when that is changed in the main clip
        const { settings, transcripts, settingsError } = latest.current
        const before = lookup(transcripts, action.transcript.clip)
        const angles = before && !settingsError ? followRename(settings.angles, before, action.transcript) : settings.angles
        if (angles !== settings.angles) {
          baseDispatch({ type: 'setSettings', settings: { ...settings, angles } })
          writeSettingsSoon({ ...settings, angles })
        }
        const renamed = before?.words.some((word, i) => word.speaker !== action.transcript.words[i]?.speaker)
        if (before && renamed && root && store) {
          settingsWrite.current = settingsWrite.current
            .then(() => renameElsewhere(root, store.short, before, action.transcript))
            .then((left) => {
              if (left.length === 0 || currentStore.current !== store) return
              const message = `the cameras in ${left.join(', ')} did not follow the new name`
              baseDispatch({ type: 'saveFailed', what: 'settings', message })
            })
            .catch(console.error)
        }
      }
      // a failed cuts.txt is written again by its own effect, once the notice is gone
      if (action.type === 'retrySave' && state.saveError?.what === 'transcript') void transcriptSync.current?.flush()
    },
    [writeSettingsSoon, state.settingsError, state.saveError, root, store],
  )
  useEffect(() => () => clearTimeout(settingsTimer.current), [])

  /**
   * Writes edits still waiting for the pause, before another folder replaces this one.
   * Returns false when the person would rather stay (the save failed, or there is an unresolved conflict).
   */
  const flushCuts = useCallback(async (): Promise<boolean> => {
    const current = currentStore.current
    const now = latest.current
    if (!current || !now.dirty || now.readOnly) return true
    if (now.conflict) {
      const file = versionFiles(current.short).cuts
      return window.confirm(`${file} has unsaved edits in conflict with the file on disk. Open the other folder and lose them?`)
    }
    try {
      await current.writeCuts(serializeCuts(now.doc), now.lastModified)
      return true
    } catch (error) {
      return window.confirm(`Your last edits to ${current.name} could not be saved (${messageOf(error)}). Open the other folder anyway and lose them?`)
    }
  }, [])

  /** The same for layers.json. */
  const flushLayers = useCallback(async (): Promise<boolean> => {
    const current = currentStore.current
    const now = latest.current
    if (!current || !now.layersDirty) return true
    if (now.layersConflict || now.layersError) {
      return window.confirm('Your titles have unsaved changes that can\'t be written to layers.json. Open the other folder and lose them?')
    }
    try {
      await current.writeLayers(now.layers, now.layersModified)
      return true
    } catch (error) {
      return window.confirm(`Your last titles in ${current.name} could not be saved (${messageOf(error)}). Open the other folder anyway and lose them?`)
    }
  }, [])

  /** The same for transcript corrections. */
  const flushTranscripts = useCallback(async (): Promise<boolean> => {
    const left = (await transcriptSync.current?.flush()) ?? []
    if (left.length === 0) return true
    const files = left.map((clip) => `transcripts/${clip}.json`).join(', ')
    return window.confirm(`Your corrections to ${files} could not be saved. Open the other folder anyway and lose them?`)
  }, [])

  /** True, having said why, while nothing else may be opened. */
  const blocked = useCallback(() => {
    if (switchBlockers.size === 0) return false
    baseDispatch({ type: 'openFailed', message: BLOCKED })
    return true
  }, [])

  const switchTo = useCallback(
    async (next: ProjectStore) => {
      if (blocked()) return
      if (!(mayDropBoxes() && (await flushCuts()) && (await flushLayers()) && (await flushTranscripts()))) return
      setShort(null)
      setOpened(next)
    },
    [blocked, flushCuts, flushLayers, flushTranscripts],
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
        if (store instanceof FsAccessStore && (await store.handle.isSameEntry(recent.handle))) return // already open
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
    [store, switchTo],
  )

  /**
   * Writes everything that is not on disk, before another version of the edit is shown. Unlike opening another folder
   * there is no "lose it anyway": gives why something could not be written, and then the version stays.
   */
  const saveAll = useCallback(async (): Promise<string | null> => {
    const current = currentStore.current!
    const now = latest.current
    const files = versionFiles(current.short)
    if (now.conflict) return `${files.cuts} changed on disk: choose which version to keep first.`
    if (now.layersConflict) return 'layers.json changed on disk: choose which titles to keep first.'
    let writingWhat = files.cuts
    try {
      if (now.dirty && !now.readOnly) {
        const text = serializeCuts(now.doc)
        const modified = await writeOnce(writingCutsNow, current, now.doc, now.lastModified, (from) => current.writeCuts(text, from))
        baseDispatch({ type: 'saved', doc: now.doc, modified })
      }
      writingWhat = 'layers.json'
      if (now.layersDirty) {
        if (now.layersError) return `Your titles can't be written: ${now.layersError}`
        const modified = await writeOnce(writingLayersNow, current, now.layers, now.layersModified, (from) => current.writeLayers(now.layers, from))
        baseDispatch({ type: 'layersSaved', layers: now.layers, modified })
      }
      writingWhat = files.settings
      clearTimeout(settingsTimer.current)
      settingsPending.current = false
      if (unsavedSettings.current) await writeSettings(current, unsavedSettings.current)
      else await settingsWrite.current
    } catch (error) {
      return `${writingWhat} could not be saved (${messageOf(error)}).`
    }
    const left = (await transcriptSync.current?.flush()) ?? []
    if (left.length > 0) return `Your corrections to ${left.map((clip) => `transcripts/${clip}.json`).join(', ')} could not be saved.`
    const boxes = await Promise.all([...beforeSwitch].map((save) => save()))
    return boxes.every(Boolean) ? null : 'plan.txt could not be saved.'
  }, [writeSettings])

  const openVersion = useCallback(
    async (name: string | null) => {
      const current = currentStore.current
      if (!current || !root || switching.current || name === current.short || blocked() || !mayDropBoxes()) return
      switching.current = true
      try {
        let problem: string | null
        let written: [CutsDoc, Layer[]]
        // once more for an edit made while the last ones were being written
        do {
          written = [latest.current.doc, latest.current.layers]
          problem = await saveAll()
        } while (!problem && (latest.current.doc !== written[0] || latest.current.layers !== written[1]))
        if (!problem && name !== null && !(await root.listShorts()).includes(name)) problem = `shorts/${name}.txt is not there any more.`
        if (currentStore.current !== current) return // another folder was opened meanwhile
        if (problem) {
          const still = current.short === null ? 'the main video' : `"${current.short}"`
          baseDispatch({ type: 'openFailed', message: `Still on ${still}. ${problem}` })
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
