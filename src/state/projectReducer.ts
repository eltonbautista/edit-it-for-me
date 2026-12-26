import { duplicateCut, moveCut, removeCut, splitCut, trimCut } from '../core/cutOps'
import { parseCuts, serializeCuts } from '../core/cutsFile'
import { durationOf, nameOf } from '../core/clipName'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Cut, CutsDoc, Layer, ParseError, ReelSettings, RenderStatus, Summary, Transcript } from '../core/types'
import type { FileRead, LayersRead } from '../store/ProjectStore'

/** One state of the edit that undo can go back to. */
export interface Step {
  cuts: Cut[]
  layers: Layer[]
}

export interface ProjectState {
  phase: 'welcome' | 'loading' | 'ready'
  storeName: string
  /** The short that is open; null for the main video. */
  version: string | null
  /** The shorts in the folder. */
  shorts: string[]
  doc: CutsDoc
  parseErrors: ParseError[]
  /** True while cuts.txt has lines we cannot parse: the app shows it but never writes over it. */
  readOnly: boolean
  selectedId: string | null
  durations: Record<string, number>
  settings: ReelSettings
  summary: Summary | null
  clips: string[]
  /** The videos and pictures in the folder that can be B-roll. */
  media: string[]
  /**
   * The disk changed under unsaved edits, or cuts.txt was deleted. Nothing is written until the person picks a side.
   * diskModified null = deleted; `clean`: nothing was unsaved, so a file that comes back is just loaded.
   */
  conflict: { diskText: string; diskModified: number | null; clean?: true } | null
  dirty: boolean
  /** layers.json: titles and whatever else is laid over the reel. */
  layers: Layer[]
  /** As lastModified, for layers.json. */
  layersModified: number | null
  layersDirty: boolean
  /** Why layers.json can't be read. While set, layers are not changed, so the file is never overwritten. */
  layersError: string | null
  /** As conflict, for layers.json. */
  layersConflict: { layers: Layer[]; modified: number | null; clean?: true } | null
  /** Apart from saveError, so that a failure of each file is retried only by its own button. */
  layersSaveError: string | null
  /** Earlier states for undo, oldest first, and the undone ones for redo, next last. */
  past: Step[]
  future: Step[]
  /** How many cut lists read from disk have replaced the shown one: after one, an id may name other footage. */
  reloads: number
  /** By clipName. Holds the user's corrections, including any not on disk yet. */
  transcripts: Record<string, Transcript>
  /** `modified` of cuts.txt as of our last read or write; null when the file does not exist. */
  lastModified: number | null
  renderUrl: string | null
  /** What the render command last said it was doing; null when it never has. */
  status: RenderStatus | null
  /** Clips this browser could not decode (no preview), so their rows say the times are typed by hand. */
  unplayable: string[]
  /** Why the last write failed. Edits stay in the doc; nothing retries until the person does (or edits again). */
  saveError: { what: 'cuts' | 'settings' | 'transcript'; message: string; retry?: true } | null
  /** reel.settings.json / summary.json exist but are not valid. Settings are not written while the first is set. */
  settingsError: string | null
  summaryError: string | null
  /** The transcript files that are there but can't be read. */
  transcriptError: string | null
  /** Why the last attempt to open a folder failed, shown until another folder opens. */
  openError: string | null
}

export type EditOp =
  | { op: 'trim'; index: number; patch: { start?: number; end?: number | null } }
  | { op: 'move'; from: number; to: number }
  | { op: 'split'; index: number; at: number }
  | { op: 'duplicate'; index: number }
  | { op: 'remove'; index: number }
  | { op: 'add'; cut: Cut }
  | { op: 'set'; cuts: Cut[] }

export type ProjectAction =
  | { type: 'loading' }
  | {
      type: 'loaded'
      storeName: string
      version?: string | null
      shorts?: string[]
      cuts: FileRead | null
      settings: ReelSettings | null
      summary: Summary | null
      clips: string[]
      media?: string[]
      renderUrl: string | null
      status?: RenderStatus | null
      settingsError?: string | null
      summaryError?: string | null
      layers?: LayersRead | null
      layersError?: string | null
    }
  /** layers.json as someone else left it (null: deleted), or why it can't be read. */
  | { type: 'externalLayers'; read: LayersRead | null }
  | { type: 'externalLayers'; error: string }
  /** Adds, changes or removes layers. */
  | { type: 'setLayers'; layers: Layer[] }
  | { type: 'layersSaved'; layers: Layer[]; modified: number }
  | { type: 'resolveLayersConflict'; choice: 'reload' | 'keep' }
  /** cuts.txt as someone else left it; modified null (and text '') means it was deleted, which keeps the edit shown. */
  | { type: 'externalCuts'; text: string; modified: number | null }
  /**
   * `on`: the cut list the edit was worked out from; if another is there by now, or a conflict, nothing happens.
   * `again`: carries on the edit before, as a held key does, so that one undo takes both.
   */
  | { type: 'edit'; edit: EditOp; on?: Cut[]; again?: boolean }
  | { type: 'undo' }
  | { type: 'redo' }
  /** The user's correction to a transcript. */
  | { type: 'setTranscript'; transcript: Transcript }
  | { type: 'select'; id: string | null }
  | { type: 'setSettings'; settings: ReelSettings }
  | { type: 'resolveConflict'; choice: 'reload' | 'keep' }
  | { type: 'durationFound'; file: string; duration: number }
  | { type: 'previewFailed'; file: string }
  /** `retry`: the transcripts named can be written again (cuts.txt always can). */
  | { type: 'saveFailed'; what: 'cuts' | 'layers' | 'settings' | 'transcript'; message: string; retry?: true }
  | { type: 'retrySave' }
  | { type: 'clearSettingsError' }
  | { type: 'openFailed'; message: string }
  | { type: 'saved'; doc: CutsDoc; modified: number }
  | {
      type: 'refreshed'
      summary?: Summary | null
      settings?: ReelSettings | null
      clips?: string[]
      media?: string[]
      shorts?: string[]
      renderUrl?: string | null
      status?: RenderStatus | null
      settingsError?: string | null
      summaryError?: string | null
      transcriptError?: string | null
      /** Only the transcripts that changed on disk; null = gone. */
      transcripts?: Record<string, Transcript | null>
    }

/** How many edits can be undone. */
const HISTORY_STEPS = 100

const EMPTY_DOC: CutsDoc = { cuts: [], trailingComments: [] }

export const initialState: ProjectState = {
  phase: 'welcome',
  storeName: '',
  version: null,
  shorts: [],
  doc: EMPTY_DOC,
  parseErrors: [],
  readOnly: false,
  selectedId: null,
  durations: {},
  settings: DEFAULT_SETTINGS,
  summary: null,
  clips: [],
  media: [],
  conflict: null,
  dirty: false,
  layers: [],
  layersModified: null,
  layersDirty: false,
  layersError: null,
  layersConflict: null,
  layersSaveError: null,
  past: [],
  future: [],
  reloads: 0,
  transcripts: {},
  lastModified: null,
  renderUrl: null,
  status: null,
  unplayable: [],
  saveError: null,
  settingsError: null,
  summaryError: null,
  transcriptError: null,
  openError: null,
}

function durationsFrom(summary: Summary | null): Record<string, number> {
  return Object.fromEntries((summary?.clips ?? []).map((clip) => [nameOf(clip.file), clip.duration]))
}

/** The doc-related fields for a freshly read cuts.txt (or none). */
function docFields(text: string | null): Pick<ProjectState, 'doc' | 'parseErrors' | 'readOnly'> {
  if (text === null) return { doc: EMPTY_DOC, parseErrors: [], readOnly: false }
  const { doc, errors } = parseCuts(text)
  return { doc, parseErrors: errors, readOnly: errors.length > 0 }
}

/**
 * Gives cuts read again from disk the ids they had before, so rows stay mounted and the selection survives:
 * first the same clip and times anywhere in the list, then the same clip at the same position (times edited).
 */
function carryIds(before: Cut[], after: Cut[]): Cut[] {
  const used = new Set<string>()
  const take = (cut: Cut, from: Cut | undefined): Cut => {
    if (!from) return cut
    used.add(from.id)
    return { ...cut, id: from.id }
  }
  const exact = after.map((cut) =>
    take(cut, before.find((old) => !used.has(old.id) && nameOf(old.file) === nameOf(cut.file) && old.start === cut.start && old.end === cut.end)),
  )
  return exact.map((cut, i) => {
    if (used.has(cut.id)) return cut
    const old = before[i]
    return old && !used.has(old.id) && nameOf(old.file) === nameOf(cut.file) ? take(cut, old) : cut
  })
}

/** Doc fields for text read from disk that replaces what is shown, keeping ids and the selection where possible. */
function reloaded(state: ProjectState, text: string): Pick<ProjectState, 'doc' | 'parseErrors' | 'readOnly' | 'selectedId'> {
  const fields = docFields(text)
  const cuts = carryIds(state.doc.cuts, fields.doc.cuts)
  const selectedId = cuts.some((cut) => cut.id === state.selectedId) ? state.selectedId : null
  return { ...fields, doc: { ...fields.doc, cuts }, selectedId }
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i])
}

/** Runs one edit; cutOps throw RangeError for impossible edits, which means "no change". */
function applyEdit(cuts: Cut[], edit: EditOp, durations: Record<string, number>): Cut[] {
  const duration = (index: number) => durationOf(durations, cuts[index]?.file ?? '') ?? Infinity
  switch (edit.op) {
    case 'trim':
      return cuts.map((cut, i) => (i === edit.index ? trimCut(cut, edit.patch, duration(i)) : cut))
    case 'move':
      return moveCut(cuts, edit.from, edit.to)
    case 'split':
      return splitCut(cuts, edit.index, edit.at, duration(edit.index))
    case 'duplicate':
      return duplicateCut(cuts, edit.index)
    case 'remove':
      return removeCut(cuts, edit.index)
    case 'add':
      return [...cuts, edit.cut]
    case 'set':
      return edit.cuts
  }
}

/** Whether two lists say the same thing (the same clips, times and notes), so going from one to the other is no edit. */
function sameCuts(a: Cut[], b: Cut[]): boolean {
  return a.length === b.length && a.every((cut, i) => {
    const other = b[i]
    return cut.file === other.file && cut.start === other.start && cut.end === other.end && cut.note === other.note
  })
}

/** Puts another cut list in place of the shown one, to be saved like any edit. */
function withCuts(state: ProjectState, cuts: Cut[]): ProjectState {
  const selectedId = cuts.some((cut) => cut.id === state.selectedId) ? state.selectedId : null
  // an edit made while asked about a deleted file is one that would be lost
  const conflict = state.conflict && { diskText: state.conflict.diskText, diskModified: state.conflict.diskModified }
  return { ...state, doc: { ...state.doc, cuts }, dirty: true, conflict, selectedId, saveError: clearedBy(state, 'cuts') }
}

/** Puts other layers in place of the shown ones, to be saved like any edit. */
function withLayers(state: ProjectState, layers: Layer[]): ProjectState {
  return { ...state, layers, layersDirty: true, layersSaveError: null }
}

/** The step before this change, added to the history. */
const remember = (state: ProjectState): Step[] => [...state.past, { cuts: state.doc.cuts, layers: state.layers }].slice(-HISTORY_STEPS)

/** The edit as an earlier or undone step had it; null when that would change a file that can't be written now. */
function goTo(state: ProjectState, step: Step | undefined): ProjectState | null {
  if (!step || state.readOnly || state.conflict) return null
  const layersChange = step.layers !== state.layers
  if (layersChange && (state.layersError || state.layersConflict)) return null
  const next = step.cuts === state.doc.cuts ? state : withCuts(state, step.cuts)
  return layersChange ? withLayers(next, step.layers) : next
}

/** layers.json as read from disk, against what is shown. */
function externalLayers(state: ProjectState, read: LayersRead | null): ProjectState {
  const base = { ...state, layersError: null }
  const modified = read?.modified ?? null
  const unsaved = state.layersDirty && !state.layersConflict?.clean
  // our own write coming back, or the file we knew returning after it had gone
  if (modified === state.layersModified) return state.layersConflict?.clean ? { ...base, layersConflict: null, layersDirty: false } : base
  if (!read) {
    if (state.layers.length === 0) return { ...base, layersModified: null, layersDirty: false, layersConflict: null }
    return { ...base, layersDirty: true, layersConflict: { layers: [], modified: null, ...(!unsaved && { clean: true as const }) } }
  }
  const same = JSON.stringify(read.layers) === JSON.stringify(state.layers)
  if (unsaved && !same) return { ...base, layersConflict: { layers: read.layers, modified: read.modified } }
  // Someone else's layers are now shown, and undo must not bring back the ones from before them.
  const taken = same ? {} : { layers: read.layers, past: [], future: [] }
  return { ...base, ...taken, layersModified: read.modified, layersDirty: false, layersConflict: null }
}

/** A new change to one file takes down its own failure notice, not one about another file. */
function clearedBy(state: ProjectState, what: NonNullable<ProjectState['saveError']>['what']): ProjectState['saveError'] {
  return state.saveError?.what === what ? null : state.saveError
}

/** What goes with the old list when another one is read from disk. */
const replaced = (state: ProjectState) => ({ past: [], future: [], reloads: state.reloads + 1 })

export function projectReducer(state: ProjectState, action: ProjectAction): ProjectState {
  switch (action.type) {
    case 'loading':
      return { ...initialState, phase: 'loading' }

    case 'loaded':
      return {
        ...initialState,
        phase: 'ready',
        storeName: action.storeName,
        version: action.version ?? null,
        shorts: action.shorts ?? [],
        ...docFields(action.cuts?.text ?? null),
        lastModified: action.cuts?.modified ?? null,
        settings: action.settings ?? DEFAULT_SETTINGS,
        summary: action.summary,
        durations: durationsFrom(action.summary),
        clips: action.clips,
        media: action.media ?? [],
        renderUrl: action.renderUrl,
        status: action.status ?? null,
        settingsError: action.settingsError ?? null,
        summaryError: action.summaryError ?? null,
        layers: action.layers?.layers ?? [],
        layersModified: action.layers?.modified ?? null,
        layersError: action.layersError ?? null,
      }

    case 'externalLayers':
      return 'error' in action ? { ...state, layersError: action.error } : externalLayers(state, action.read)

    case 'setLayers':
      if (state.readOnly || state.conflict || state.layersError || state.layersConflict) return state
      return { ...withLayers(state, action.layers), past: remember(state), future: [] }

    case 'layersSaved':
      return { ...state, layersModified: action.modified, layersDirty: state.layers !== action.layers, layersSaveError: null }

    case 'resolveLayersConflict': {
      if (!state.layersConflict) return state
      const { layers, modified } = state.layersConflict
      if (action.choice === 'keep') return { ...state, layersConflict: null, layersModified: modified }
      return { ...state, layers, layersModified: modified, layersDirty: false, layersConflict: null, past: [], future: [] }
    }

    case 'externalCuts': {
      const unsaved = state.dirty && !state.conflict?.clean
      // our own write coming back, or the file we knew returning after it had gone
      if (action.modified === state.lastModified) return state.conflict?.clean ? { ...state, conflict: null, dirty: false } : state
      // A deleted file never takes the edit with it: the person says whether it goes.
      if (action.modified === null) {
        if (serializeCuts(state.doc) === '') return { ...state, lastModified: null, dirty: false, conflict: null }
        const conflict: ProjectState['conflict'] = { diskText: '', diskModified: null, ...(!unsaved && { clean: true }) }
        return { ...state, dirty: true, conflict }
      }
      if (unsaved) {
        // The disk already says exactly what we show (e.g. our write, seen before its answer): nothing to resolve.
        if (action.text === serializeCuts(state.doc)) return { ...state, dirty: false, lastModified: action.modified, conflict: null }
        return { ...state, conflict: { diskText: action.text, diskModified: action.modified } }
      }
      // Someone else's list is now shown, and undo must not bring back the one from before it.
      return {
        ...state,
        ...(action.text === serializeCuts(state.doc) ? {} : replaced(state)),
        ...reloaded(state, action.text),
        lastModified: action.modified,
        dirty: false,
        conflict: null,
      }
    }

    case 'edit': {
      if (state.readOnly) return state
      if (action.on && (action.on !== state.doc.cuts || state.conflict)) return state
      let cuts: Cut[]
      try {
        cuts = applyEdit(state.doc.cuts, action.edit, state.durations)
      } catch (error) {
        if (error instanceof RangeError) return state
        throw error
      }
      if (sameCuts(cuts, state.doc.cuts)) return state // e.g. a row dropped where it was: no undo step, no write
      const next = withCuts(state, cuts)
      if (action.edit.op === 'add') next.selectedId = action.edit.cut.id
      const past = action.again && state.past.length > 0 ? state.past : remember(state)
      return { ...next, past, future: [] }
    }

    case 'undo': {
      const next = goTo(state, state.past.at(-1))
      if (!next) return state
      return { ...next, past: state.past.slice(0, -1), future: [...state.future, { cuts: state.doc.cuts, layers: state.layers }] }
    }

    case 'redo': {
      const next = goTo(state, state.future.at(-1))
      if (!next) return state
      return { ...next, past: remember(state), future: state.future.slice(0, -1) }
    }

    case 'setTranscript':
      return {
        ...state,
        transcripts: { ...state.transcripts, [action.transcript.clip]: action.transcript },
        saveError: clearedBy(state, 'transcript'),
      }

    case 'select':
      return { ...state, selectedId: action.id }

    case 'setSettings':
      if (state.settingsError) return state
      return { ...state, settings: action.settings, saveError: clearedBy(state, 'settings') }

    case 'resolveConflict': {
      if (!state.conflict) return state
      // Keeping ours means replacing the disk version we just saw, so the write is allowed to go through.
      // The history stays with it: every step is an earlier version of the list the person chose.
      if (action.choice === 'keep') return { ...state, conflict: null, lastModified: state.conflict.diskModified }
      const { diskText, diskModified } = state.conflict
      return { ...state, ...replaced(state), ...reloaded(state, diskText), lastModified: diskModified, dirty: false, conflict: null }
    }

    case 'durationFound':
      return { ...state, durations: { ...state.durations, [nameOf(action.file)]: action.duration } }

    case 'saveFailed':
      if (action.what === 'layers') return { ...state, layersSaveError: action.message }
      return { ...state, saveError: { what: action.what, message: action.message, ...(action.retry && { retry: action.retry }) } }

    case 'retrySave':
      return { ...state, saveError: null, layersSaveError: null }

    case 'openFailed':
      return { ...state, openError: action.message, phase: state.phase === 'loading' ? 'welcome' : state.phase }

    case 'clearSettingsError':
      return { ...state, settingsError: null }

    case 'previewFailed':
      return state.unplayable.includes(nameOf(action.file)) ? state : { ...state, unplayable: [...state.unplayable, nameOf(action.file)] }

    case 'saved':
      // Edits made while the write ran produced a newer doc object: those still need saving.
      return { ...state, lastModified: action.modified, dirty: state.doc !== action.doc, saveError: clearedBy(state, 'cuts') }

    case 'refreshed': {
      const clipsSame = action.clips === undefined || sameList(action.clips, state.clips)
      const mediaSame = action.media === undefined || sameList(action.media, state.media)
      const shortsSame = action.shorts === undefined || sameList(action.shorts, state.shorts)
      const onlyFiles = Object.keys(action).every((key) => key === 'type' || key === 'clips' || key === 'media' || key === 'shorts')
      if (onlyFiles && clipsSame && mediaSame && shortsSame) return state // the periodic check of the folder found nothing new
      const next = { ...state }
      if (action.summary !== undefined) {
        next.summary = action.summary
        next.durations = { ...state.durations, ...durationsFrom(action.summary) }
      }
      if (action.settings !== undefined) next.settings = action.settings ?? DEFAULT_SETTINGS
      if (action.settingsError !== undefined) next.settingsError = action.settingsError
      if (action.summaryError !== undefined) next.summaryError = action.summaryError
      if (action.transcriptError !== undefined) next.transcriptError = action.transcriptError
      if (!clipsSame && action.clips !== undefined) next.clips = action.clips
      if (!mediaSame && action.media !== undefined) next.media = action.media
      if (!shortsSame && action.shorts !== undefined) next.shorts = action.shorts
      if (action.renderUrl !== undefined) next.renderUrl = action.renderUrl
      if (action.status !== undefined) next.status = action.status
      if (action.transcripts !== undefined) {
        // a Map, as assigning to a plain object's "__proto__" would not make an entry
        const transcripts = new Map(Object.entries(state.transcripts))
        for (const [clip, transcript] of Object.entries(action.transcripts)) {
          if (transcript) transcripts.set(clip, transcript)
          else transcripts.delete(clip)
        }
        next.transcripts = Object.fromEntries(transcripts)
      }
      return next
    }
  }
}
