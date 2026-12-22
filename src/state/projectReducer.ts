import { duplicateCut, moveCut, removeCut, splitCut, trimCut } from '../core/cutOps'
import { parseCuts, serializeCuts } from '../core/cutsFile'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Cut, CutsDoc, ParseError, ReelSettings, RenderStatus, Summary } from '../core/types'
import type { FileRead } from '../store/ProjectStore'

export interface ProjectState {
  phase: 'welcome' | 'loading' | 'ready'
  storeName: string
  doc: CutsDoc
  parseErrors: ParseError[]
  /** True while cuts.txt has lines we cannot parse: the app shows it but never writes over it. */
  readOnly: boolean
  selectedId: string | null
  durations: Record<string, number>
  settings: ReelSettings
  summary: Summary | null
  clips: string[]
  /** The disk changed under unsaved edits. Nothing is written until the person picks a side. diskModified null = deleted. */
  conflict: { diskText: string; diskModified: number | null } | null
  dirty: boolean
  /** `modified` of cuts.txt as of our last read or write; null when the file does not exist. */
  lastModified: number | null
  renderUrl: string | null
  /** What the render command last said it was doing; null when it never has. */
  status: RenderStatus | null
  /** Clips this browser could not decode (no preview), so their rows say the times are typed by hand. */
  unplayable: string[]
  /** Why the last write failed. Edits stay in the doc; nothing retries until the person does (or edits again). */
  saveError: { what: 'cuts' | 'settings'; message: string } | null
  /** reel.settings.json / summary.json exist but are not valid. Settings are not written while the first is set. */
  settingsError: string | null
  summaryError: string | null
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

export type ProjectAction =
  | { type: 'loading' }
  | {
      type: 'loaded'
      storeName: string
      cuts: FileRead | null
      settings: ReelSettings | null
      summary: Summary | null
      clips: string[]
      renderUrl: string | null
      status?: RenderStatus | null
      settingsError?: string | null
      summaryError?: string | null
    }
  /** cuts.txt as someone else left it; modified null (and text '') means it was deleted. */
  | { type: 'externalCuts'; text: string; modified: number | null }
  | { type: 'edit'; edit: EditOp }
  | { type: 'select'; id: string | null }
  | { type: 'setSettings'; settings: ReelSettings }
  | { type: 'resolveConflict'; choice: 'reload' | 'keep' }
  | { type: 'durationFound'; file: string; duration: number }
  | { type: 'previewFailed'; file: string }
  | { type: 'saveFailed'; what: 'cuts' | 'settings'; message: string }
  | { type: 'retrySave' }
  | { type: 'clearSettingsError' }
  | { type: 'openFailed'; message: string }
  | { type: 'saved'; doc: CutsDoc; modified: number }
  | {
      type: 'refreshed'
      summary?: Summary | null
      settings?: ReelSettings | null
      clips?: string[]
      renderUrl?: string | null
      status?: RenderStatus | null
      settingsError?: string | null
      summaryError?: string | null
    }

const EMPTY_DOC: CutsDoc = { cuts: [], trailingComments: [] }

export const initialState: ProjectState = {
  phase: 'welcome',
  storeName: '',
  doc: EMPTY_DOC,
  parseErrors: [],
  readOnly: false,
  selectedId: null,
  durations: {},
  settings: DEFAULT_SETTINGS,
  summary: null,
  clips: [],
  conflict: null,
  dirty: false,
  lastModified: null,
  renderUrl: null,
  status: null,
  unplayable: [],
  saveError: null,
  settingsError: null,
  summaryError: null,
  openError: null,
}

function durationsFrom(summary: Summary | null): Record<string, number> {
  return Object.fromEntries((summary?.clips ?? []).map((clip) => [clip.file, clip.duration]))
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
    take(cut, before.find((old) => !used.has(old.id) && old.file === cut.file && old.start === cut.start && old.end === cut.end)),
  )
  return exact.map((cut, i) => {
    if (used.has(cut.id)) return cut
    const old = before[i]
    return old && !used.has(old.id) && old.file === cut.file ? take(cut, old) : cut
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
  const duration = (index: number) => durations[cuts[index]?.file] ?? Infinity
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
  }
}

export function projectReducer(state: ProjectState, action: ProjectAction): ProjectState {
  switch (action.type) {
    case 'loading':
      return { ...initialState, phase: 'loading' }

    case 'loaded':
      return {
        ...initialState,
        phase: 'ready',
        storeName: action.storeName,
        ...docFields(action.cuts?.text ?? null),
        lastModified: action.cuts?.modified ?? null,
        settings: action.settings ?? DEFAULT_SETTINGS,
        summary: action.summary,
        durations: durationsFrom(action.summary),
        clips: action.clips,
        renderUrl: action.renderUrl,
        status: action.status ?? null,
        settingsError: action.settingsError ?? null,
        summaryError: action.summaryError ?? null,
      }

    case 'externalCuts':
      if (action.modified === state.lastModified) return state // our own write coming back
      if (state.dirty) {
        // The disk already says exactly what we show (e.g. our write, seen before its answer): nothing to resolve.
        if (action.text === serializeCuts(state.doc)) return { ...state, dirty: false, lastModified: action.modified, conflict: null }
        return { ...state, conflict: { diskText: action.text, diskModified: action.modified } }
      }
      return { ...state, ...reloaded(state, action.text), lastModified: action.modified, conflict: null }

    case 'edit': {
      if (state.readOnly) return state
      let cuts: Cut[]
      try {
        cuts = applyEdit(state.doc.cuts, action.edit, state.durations)
      } catch (error) {
        if (error instanceof RangeError) return state
        throw error
      }
      const selectedId =
        action.edit.op === 'add'
          ? action.edit.cut.id
          : cuts.some((cut) => cut.id === state.selectedId)
            ? state.selectedId
            : null
      return { ...state, doc: { ...state.doc, cuts }, dirty: true, selectedId, saveError: null }
    }

    case 'select':
      return { ...state, selectedId: action.id }

    case 'setSettings':
      if (state.settingsError) return state
      return { ...state, settings: action.settings, saveError: state.saveError?.what === 'settings' ? null : state.saveError }

    case 'resolveConflict': {
      if (!state.conflict) return state
      // Keeping ours means replacing the disk version we just saw, so the write is allowed to go through.
      if (action.choice === 'keep') return { ...state, conflict: null, lastModified: state.conflict.diskModified }
      const { diskText, diskModified } = state.conflict
      return { ...state, ...reloaded(state, diskText), lastModified: diskModified, dirty: false, conflict: null }
    }

    case 'durationFound':
      return { ...state, durations: { ...state.durations, [action.file]: action.duration } }

    case 'saveFailed':
      return { ...state, saveError: { what: action.what, message: action.message } }

    case 'retrySave':
      return { ...state, saveError: null }

    case 'openFailed':
      return { ...state, openError: action.message, phase: state.phase === 'loading' ? 'welcome' : state.phase }

    case 'clearSettingsError':
      return { ...state, settingsError: null }

    case 'previewFailed':
      return state.unplayable.includes(action.file) ? state : { ...state, unplayable: [...state.unplayable, action.file] }

    case 'saved':
      // Edits made while the write ran produced a newer doc object: those still need saving.
      return { ...state, lastModified: action.modified, dirty: state.doc !== action.doc, saveError: null }

    case 'refreshed': {
      const clipsSame = action.clips === undefined || sameList(action.clips, state.clips)
      const onlyClips = Object.keys(action).every((key) => key === 'type' || key === 'clips')
      if (onlyClips && clipsSame) return state // the periodic clip check found nothing new
      const next = { ...state }
      if (action.summary !== undefined) {
        next.summary = action.summary
        next.durations = { ...state.durations, ...durationsFrom(action.summary) }
      }
      if (action.settings !== undefined) next.settings = action.settings ?? DEFAULT_SETTINGS
      if (action.settingsError !== undefined) next.settingsError = action.settingsError
      if (action.summaryError !== undefined) next.summaryError = action.summaryError
      if (!clipsSame && action.clips !== undefined) next.clips = action.clips
      if (action.renderUrl !== undefined) next.renderUrl = action.renderUrl
      if (action.status !== undefined) next.status = action.status
      return next
    }
  }
}
