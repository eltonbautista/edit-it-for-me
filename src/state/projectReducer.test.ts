import { DEFAULT_SETTINGS } from '../core/types'
import type { Cut } from '../core/types'
import { initialState, projectReducer } from './projectReducer'
import type { ProjectAction, ProjectState } from './projectReducer'

const loadAction = (cutsText: string | null, modified = 100): ProjectAction => ({
  type: 'loaded',
  storeName: 'trip',
  cuts: cutsText === null ? null : { text: cutsText, modified },
  settings: null,
  summary: null,
  clips: [],
  renderUrl: null,
})

const loaded = (cutsText: string | null, modified = 100): ProjectState =>
  projectReducer(initialState, loadAction(cutsText, modified))

const two = 'a.mp4 1 2\nb.mp4 3 4\n'

describe('loading', () => {
  it('starts on the welcome screen', () => {
    expect(initialState.phase).toBe('welcome')
  })

  it('shows loading while a folder opens', () => {
    expect(projectReducer(initialState, { type: 'loading' }).phase).toBe('loading')
  })

  it('with no cuts.txt gives an empty, clean, editable doc', () => {
    const state = loaded(null)
    expect(state).toMatchObject({ phase: 'ready', storeName: 'trip', dirty: false, readOnly: false, lastModified: null })
    expect(state.doc).toEqual({ cuts: [], trailingComments: [] })
  })

  it('parses cuts.txt into the doc and remembers its modified time', () => {
    const state = loaded(two, 123)
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['a.mp4', 'b.mp4'])
    expect(state.lastModified).toBe(123)
    expect(state.dirty).toBe(false)
  })

  it('goes read-only when a line cannot be parsed', () => {
    const state = loaded('a.mov 0:01\n')
    expect(state.readOnly).toBe(true)
    expect(state.parseErrors[0].line).toBe(1)
  })

  it('merges stored settings over the defaults and seeds durations from the summary', () => {
    const summary = { version: 1 as const, clips: [{ file: 'a.mp4', duration: 6, width: 1, height: 1, hdr: false, hasAudio: true, scenes: [], transcript: [] }] }
    const state = projectReducer(initialState, {
      ...(loadAction(null) as Extract<ProjectAction, { type: 'loaded' }>),
      settings: { ...DEFAULT_SETTINGS, maxLength: 30 },
      summary,
    })
    expect(state.settings.maxLength).toBe(30)
    expect(state.durations).toEqual({ 'a.mp4': 6 })
  })
})

describe('edit', () => {
  it('marks the doc dirty and applies the operation', () => {
    const state = projectReducer(loaded(two), { type: 'edit', edit: { op: 'move', from: 0, to: 1 } })
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['b.mp4', 'a.mp4'])
    expect(state.dirty).toBe(true)
  })

  it('is ignored while the file has parse errors', () => {
    const before = loaded('a.mov 0:01\nb.mp4 3 4\n')
    const after = projectReducer(before, { type: 'edit', edit: { op: 'remove', index: 0 } })
    expect(after).toBe(before)
  })

  it('leaves state unchanged when the operation is not allowed (e.g. a cut too short)', () => {
    const before = loaded(two)
    const after = projectReducer(before, { type: 'edit', edit: { op: 'trim', index: 0, patch: { end: 1.01 } } })
    expect(after).toBe(before)
  })

  it('trims using the clip duration to clamp the end', () => {
    const base = loaded(two)
    const known = projectReducer(base, { type: 'durationFound', file: 'a.mp4', duration: 5 })
    const state = projectReducer(known, { type: 'edit', edit: { op: 'trim', index: 0, patch: { end: 99 } } })
    expect(state.doc.cuts[0].end).toBe(5)
  })

  it('adds, duplicates and splits cuts', () => {
    const cut: Cut = { id: 'new', file: 'c.mp4', start: 0, end: 2 }
    let state = projectReducer(loaded(two), { type: 'edit', edit: { op: 'add', cut } })
    expect(state.doc.cuts).toHaveLength(3)
    expect(state.selectedId).toBe('new')
    state = projectReducer(state, { type: 'edit', edit: { op: 'duplicate', index: 0 } })
    expect(state.doc.cuts).toHaveLength(4)
    state = projectReducer(state, { type: 'edit', edit: { op: 'split', index: 3, at: 1 } })
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['a.mp4', 'a.mp4', 'b.mp4', 'c.mp4', 'c.mp4'])
  })

  it('clears the selection when the selected cut is removed', () => {
    const base = loaded(two)
    const selected = projectReducer(base, { type: 'select', id: base.doc.cuts[0].id })
    const state = projectReducer(selected, { type: 'edit', edit: { op: 'remove', index: 0 } })
    expect(state.selectedId).toBeNull()
  })
})

describe('external cuts.txt changes', () => {
  const external = (modified: number, text = 'z.mp4 5 6\n'): ProjectAction => ({ type: 'externalCuts', text, modified })

  it('is ignored when it is our own write (same modified time)', () => {
    const before = loaded(two, 100)
    expect(projectReducer(before, external(100))).toBe(before)
  })

  it('replaces the doc silently while there are no unsaved edits', () => {
    const state = projectReducer(loaded(two, 100), external(200))
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['z.mp4'])
    expect(state).toMatchObject({ lastModified: 200, conflict: null, dirty: false })
  })

  it('goes read-only if the new text is half-written, and recovers when it is fixed', () => {
    const broken = projectReducer(loaded(two, 100), external(200, 'z.mov 0:01\n'))
    expect(broken.readOnly).toBe(true)
    const fixed = projectReducer(broken, external(300))
    expect(fixed.readOnly).toBe(false)
  })

  it('raises a conflict and keeps the local doc while there are unsaved edits', () => {
    const dirty = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(dirty, external(200))
    expect(state.conflict).toEqual({ diskText: 'z.mp4 5 6\n', diskModified: 200 })
    expect(state.doc).toBe(dirty.doc)
    expect(state.dirty).toBe(true)
  })
})

describe('resolveConflict', () => {
  const conflicted = () => {
    const dirty = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    return projectReducer(dirty, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 200 })
  }

  it("'reload' takes the disk version and clears dirty", () => {
    const state = projectReducer(conflicted(), { type: 'resolveConflict', choice: 'reload' })
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['z.mp4'])
    expect(state).toMatchObject({ conflict: null, dirty: false, lastModified: 200 })
  })

  it("'keep' clears the conflict and stays dirty so our version is written", () => {
    const before = conflicted()
    const state = projectReducer(before, { type: 'resolveConflict', choice: 'keep' })
    expect(state).toMatchObject({ conflict: null, dirty: true })
    expect(state.doc).toBe(before.doc)
  })
})

describe('saved', () => {
  it('records the modified time and clears dirty when the saved doc is still the current one', () => {
    const dirty = projectReducer(loaded(two), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(dirty, { type: 'saved', doc: dirty.doc, modified: 500 })
    expect(state).toMatchObject({ dirty: false, lastModified: 500 })
  })

  it('stays dirty when the person edited again while the write was running', () => {
    const first = projectReducer(loaded(two), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const second = projectReducer(first, { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(second, { type: 'saved', doc: first.doc, modified: 500 })
    expect(state).toMatchObject({ dirty: true, lastModified: 500 })
  })
})

describe('other updates', () => {
  it('select, setSettings, durationFound and refreshed update their fields', () => {
    let state = loaded(two)
    state = projectReducer(state, { type: 'select', id: 'x' })
    state = projectReducer(state, { type: 'setSettings', settings: { ...DEFAULT_SETTINGS, fit: 'blur' } })
    state = projectReducer(state, { type: 'durationFound', file: 'a.mp4', duration: 9 })
    state = projectReducer(state, { type: 'refreshed', clips: ['a.mp4'], renderUrl: 'blob:r' })
    expect(state).toMatchObject({ selectedId: 'x', clips: ['a.mp4'], renderUrl: 'blob:r' })
    expect(state.settings.fit).toBe('blur')
    expect(state.durations['a.mp4']).toBe(9)
  })
})

describe('previewFailed', () => {
  it('remembers each clip the browser cannot play, once', () => {
    let state = loaded(two)
    state = projectReducer(state, { type: 'previewFailed', file: 'a.mp4' })
    const again = projectReducer(state, { type: 'previewFailed', file: 'a.mp4' })
    expect(state.unplayable).toEqual(['a.mp4'])
    expect(again).toBe(state)
  })
})

describe('save failures', () => {
  const dirty = () => projectReducer(loaded(two), { type: 'edit', edit: { op: 'remove', index: 0 } })

  it('keeps the edits and records why the save failed', () => {
    const state = projectReducer(dirty(), { type: 'saveFailed', what: 'cuts', message: 'disk full' })
    expect(state.saveError).toEqual({ what: 'cuts', message: 'disk full' })
    expect(state.dirty).toBe(true)
  })

  it('retrySave clears the error so the write is tried again', () => {
    const failed = projectReducer(dirty(), { type: 'saveFailed', what: 'cuts', message: 'x' })
    expect(projectReducer(failed, { type: 'retrySave' }).saveError).toBeNull()
  })

  it('a later edit, or a successful save, clears the error', () => {
    const failed = projectReducer(dirty(), { type: 'saveFailed', what: 'cuts', message: 'x' })
    expect(projectReducer(failed, { type: 'edit', edit: { op: 'remove', index: 0 } }).saveError).toBeNull()
    expect(projectReducer(failed, { type: 'saved', doc: failed.doc, modified: 9 }).saveError).toBeNull()
  })
})

describe("'keep' after a conflict", () => {
  it('takes the disk file as the version we are replacing, so the write is allowed', () => {
    const dirty = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const conflicted = projectReducer(dirty, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 200 })
    expect(projectReducer(conflicted, { type: 'resolveConflict', choice: 'keep' }).lastModified).toBe(200)
  })
})

describe('files that exist but are invalid', () => {
  const withErrors = () =>
    projectReducer(initialState, {
      ...(loadAction(null) as Extract<ProjectAction, { type: 'loaded' }>),
      settingsError: 'reel.settings.json is not valid',
      summaryError: 'summary.json is not valid',
    })

  it('remembers the problem, and ignores settings changes until it is cleared', () => {
    const state = withErrors()
    expect(state).toMatchObject({ settingsError: 'reel.settings.json is not valid', summaryError: 'summary.json is not valid' })
    const after = projectReducer(state, { type: 'setSettings', settings: { ...DEFAULT_SETTINGS, fit: 'blur' } })
    expect(after).toBe(state)
    const cleared = projectReducer(state, { type: 'clearSettingsError' })
    expect(cleared.settingsError).toBeNull()
    expect(projectReducer(cleared, { type: 'setSettings', settings: { ...DEFAULT_SETTINGS, fit: 'blur' } }).settings.fit).toBe('blur')
  })

  it('a good file read later clears the problem', () => {
    const state = projectReducer(withErrors(), { type: 'refreshed', settings: DEFAULT_SETTINGS, settingsError: null })
    expect(state.settingsError).toBeNull()
  })
})
