import { DEFAULT_SETTINGS } from '../core/types'
import type { Cut, Layer, TitleLayer, Transcript } from '../core/types'
import { initialState, projectReducer } from './projectReducer'
import type { EditOp, ProjectAction, ProjectState } from './projectReducer'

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
  it('worked out from a list that is no longer shown, or during a conflict, does nothing', () => {
    const state = loaded(two)
    const trim: ProjectAction = { type: 'edit', edit: { op: 'trim', index: 0, patch: { end: 1.5 } }, on: state.doc.cuts }
    expect(projectReducer(state, trim).doc.cuts[0].end).toBe(1.5)
    const other = projectReducer(state, { type: 'externalCuts', text: 'b.mp4 3 4\na.mp4 1 2\n', modified: 200 })
    expect(projectReducer(other, trim)).toBe(other)
    const conflicted = { ...state, conflict: { diskText: '', diskModified: null } }
    expect(projectReducer(conflicted, trim)).toBe(conflicted)
  })

  it('that carries on the last one is undone with it, or is its own step after an outside change', () => {
    const end = (to: number, again: boolean): ProjectAction => ({ type: 'edit', edit: { op: 'trim', index: 0, patch: { end: to } }, again })
    let state = [end(1.9, false), end(1.8, true)].reduce(projectReducer, loaded(two))
    expect(state.past).toHaveLength(1)
    expect(projectReducer(state, { type: 'undo' }).doc.cuts[0].end).toBe(2)
    state = projectReducer(loaded(two), end(1.8, true))
    expect(state.past).toHaveLength(1)
  })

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

describe('own writes and external reloads', () => {
  it('is not a conflict when the disk already holds exactly what we show', () => {
    const dirty = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(dirty, { type: 'externalCuts', text: 'b.mp4 3 4\n', modified: 300 })
    expect(state).toMatchObject({ conflict: null, dirty: false, lastModified: 300 })
  })

  it('keeps the ids, and the selection, of cuts that are still there after a reload', () => {
    const base = loaded(two, 100)
    const selected = projectReducer(base, { type: 'select', id: base.doc.cuts[1].id })
    const state = projectReducer(selected, { type: 'externalCuts', text: 'z.mp4 9 10\nb.mp4 3 4\na.mp4 1 2\n', modified: 200 })
    expect(state.doc.cuts[1].id).toBe(base.doc.cuts[1].id)
    expect(state.doc.cuts[2].id).toBe(base.doc.cuts[0].id)
    expect(state.selectedId).toBe(base.doc.cuts[1].id)
  })

  it('carries an id to a cut whose times changed but whose clip and position did not', () => {
    const base = loaded(two, 100)
    const state = projectReducer(base, { type: 'externalCuts', text: 'a.mp4 1 3\nb.mp4 3 4\n', modified: 200 })
    expect(state.doc.cuts.map((c) => c.id)).toEqual(base.doc.cuts.map((c) => c.id))
  })
})

describe('cuts.txt deleted by someone else', () => {
  const deleted: ProjectAction = { type: 'externalCuts', text: '', modified: null }

  it('keeps the edit on screen and undoable, and asks', () => {
    const edited = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const saved = projectReducer(edited, { type: 'saved', doc: edited.doc, modified: 150 })
    const state = projectReducer(saved, deleted)
    expect(state.doc).toBe(saved.doc)
    expect(state).toMatchObject({ dirty: true, conflict: { diskModified: null } })
    const kept = projectReducer(state, { type: 'resolveConflict', choice: 'keep' })
    expect(kept).toMatchObject({ lastModified: null, dirty: true, conflict: null })
    expect(projectReducer(kept, { type: 'undo' }).doc.cuts).toHaveLength(2)
  })

  it('empties the edit only when the person reloads', () => {
    const state = projectReducer(projectReducer(loaded(two, 100), deleted), { type: 'resolveConflict', choice: 'reload' })
    expect(state.doc.cuts).toEqual([])
    expect(state).toMatchObject({ lastModified: null, dirty: false, conflict: null })
  })

  it('has nothing to ask about when the edit is empty', () => {
    expect(projectReducer(loaded('', 100), deleted)).toMatchObject({ lastModified: null, conflict: null, dirty: false })
  })

  it('loads what comes back in its place when nothing was unsaved', () => {
    const state = projectReducer(projectReducer(loaded(two, 100), deleted), { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 300 })
    expect(state.doc.cuts.map((c) => c.file)).toEqual(['z.mp4'])
    expect(state).toMatchObject({ conflict: null, dirty: false })
  })

  it('takes the question back when the same file returns', () => {
    const state = projectReducer(projectReducer(loaded(two, 100), deleted), { type: 'externalCuts', text: two, modified: 100 })
    expect(state).toMatchObject({ conflict: null, dirty: false, lastModified: 100 })
  })

  it('asks again, not loading, when the edit was changed while the question was open', () => {
    const changed = projectReducer(projectReducer(loaded(two, 100), deleted), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(changed, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 300 })
    expect(state.doc.cuts).toHaveLength(1)
    expect(state.conflict).toEqual({ diskText: 'z.mp4 5 6\n', diskModified: 300 })
  })

  it('raises a conflict when there are unsaved edits; keeping them writes a new file', () => {
    const dirty = projectReducer(loaded(two, 100), { type: 'edit', edit: { op: 'remove', index: 0 } })
    const state = projectReducer(dirty, deleted)
    expect(state.conflict).toEqual({ diskText: '', diskModified: null })
    expect(projectReducer(state, { type: 'resolveConflict', choice: 'keep' })).toMatchObject({ lastModified: null, dirty: true })
  })
})

describe('refreshed clips', () => {
  it('returns the same state when the clip list did not change', () => {
    const state = projectReducer(loaded(two), { type: 'refreshed', clips: ['a.mp4'] })
    expect(projectReducer(state, { type: 'refreshed', clips: ['a.mp4'] })).toBe(state)
  })
})

describe('opening a folder fails', () => {
  it('goes back to the welcome screen with the reason when it fails while loading', () => {
    const state = projectReducer(projectReducer(initialState, { type: 'loading' }), { type: 'openFailed', message: 'The folder is gone' })
    expect(state).toMatchObject({ phase: 'welcome', openError: 'The folder is gone' })
  })

  it('keeps the open project and shows the reason when reopening another one fails', () => {
    const state = projectReducer(loaded(two), { type: 'openFailed', message: 'No permission' })
    expect(state).toMatchObject({ phase: 'ready', openError: 'No permission' })
    expect(state.doc.cuts).toHaveLength(2)
  })

  it('clears the reason once a folder opens', () => {
    const failed = projectReducer(initialState, { type: 'openFailed', message: 'x' })
    expect(projectReducer(failed, { type: 'loading' }).openError).toBeNull()
  })
})

const run = (state: ProjectState, ...actions: ProjectAction[]) => actions.reduce(projectReducer, state)
const removeFirst: ProjectAction = { type: 'edit', edit: { op: 'remove', index: 0 } }
const files = (state: ProjectState) => state.doc.cuts.map((c) => c.file)

describe('undo and redo', () => {
  it('undo brings back the list before the last edit, and redo makes the edit again', () => {
    const undone = run(loaded(two), removeFirst, { type: 'undo' })
    expect(files(undone)).toEqual(['a.mp4', 'b.mp4'])
    expect(files(run(undone, { type: 'redo' }))).toEqual(['b.mp4'])
  })

  it('marks the doc dirty, so what is shown is written', () => {
    const edited = run(loaded(two), removeFirst)
    const saved = run(edited, { type: 'saved', doc: edited.doc, modified: 200 })
    const undone = run(saved, { type: 'undo' })
    expect(undone.dirty).toBe(true)
    const resaved = run(undone, { type: 'saved', doc: undone.doc, modified: 300 })
    expect(run(resaved, { type: 'redo' }).dirty).toBe(true)
  })

  it("replaces the whole list with a 'set' edit, which can be undone", () => {
    const state = run(loaded(two), { type: 'edit', edit: { op: 'set', cuts: [{ id: 'n', file: 'c.mp4', start: 0, end: 1 }] } })
    expect(files(state)).toEqual(['c.mp4'])
    expect(files(run(state, { type: 'undo' }))).toEqual(['a.mp4', 'b.mp4'])
  })

  it('does nothing when there is nothing to undo or redo', () => {
    const state = loaded(two)
    expect(run(state, { type: 'undo' })).toBe(state)
    expect(run(state, { type: 'redo' })).toBe(state)
  })

  it('a new edit throws away what could have been redone', () => {
    const state = run(loaded(two), removeFirst, { type: 'undo' }, { type: 'edit', edit: { op: 'duplicate', index: 0 } })
    expect(state.future).toEqual([])
  })

  it.each<[string, EditOp]>([
    ['a cut dropped where it already is', { op: 'move', from: 0, to: 0 }],
    ['a time typed as it already was', { op: 'trim', index: 0, patch: { start: 1, end: 2 } }],
    ['the same list set again', { op: 'set', cuts: [{ id: 'x', file: 'a.mp4', start: 1, end: 2 }] }],
  ])('keeps no step, and writes nothing, for %s', (_, edit) => {
    const base = loaded('a.mp4 1 2\n')
    if (edit.op === 'set') edit.cuts[0].id = base.doc.cuts[0].id
    expect(run(base, { type: 'edit', edit })).toBe(base)
  })

  it('remembers 100 steps', () => {
    let state = loaded(two)
    for (let i = 0; i < 101; i++) state = run(state, { type: 'edit', edit: { op: 'duplicate', index: 0 } })
    expect(state.past).toHaveLength(100)
    for (let i = 0; i < 101; i++) state = run(state, { type: 'undo' })
    expect(state.doc.cuts).toHaveLength(3) // the very first list, of 2, has been forgotten
  })

  it('is ignored while the file has parse errors', () => {
    const broken = run(loaded(two), removeFirst)
    const readOnly = { ...broken, readOnly: true }
    expect(run(readOnly, { type: 'undo' })).toBe(readOnly)
  })

  it('forgets the history when someone else changes cuts.txt, so undo cannot bring back a stale list', () => {
    const edited = run(loaded(two), removeFirst, removeFirst, { type: 'undo' })
    const saved = run(edited, { type: 'saved', doc: edited.doc, modified: 200 })
    const state = run(saved, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 300 })
    expect(state).toMatchObject({ past: [], future: [] })
    expect(files(run(state, { type: 'undo' }))).toEqual(['z.mp4'])
  })

  it('keeps the history when the file is only rewritten with what is already shown', () => {
    const edited = run(loaded(two), removeFirst)
    const saved = run(edited, { type: 'saved', doc: edited.doc, modified: 200 })
    expect(run(saved, { type: 'externalCuts', text: 'b.mp4 3 4\n', modified: 300 }).past).toHaveLength(1)
  })

  describe('after a conflict', () => {
    const conflicted = () => run(loaded(two), removeFirst, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 200 })

    it("'reload' forgets the history", () => {
      const state = run(conflicted(), { type: 'resolveConflict', choice: 'reload' })
      expect(state).toMatchObject({ past: [], future: [] })
    })

    it("'keep' keeps my history, since my list is the one that stays", () => {
      const state = run(conflicted(), { type: 'resolveConflict', choice: 'keep' }, { type: 'undo' })
      expect(files(state)).toEqual(['a.mp4', 'b.mp4'])
    })

    it('neither undoes nor redoes before the choice is made', () => {
      const undone = run(loaded(two), removeFirst, removeFirst, { type: 'undo' })
      const state = run(undone, { type: 'externalCuts', text: 'z.mp4 5 6\n', modified: 200 })
      expect(state.conflict).not.toBeNull()
      expect(run(state, { type: 'undo' })).toBe(state)
      expect(run(state, { type: 'redo' })).toBe(state)
    })
  })
})

describe('transcripts', () => {
  const transcript = (text: string): Transcript => ({
    version: 1, clip: 'a.mp4', size: 1, language: null, words: [{ start: 0, end: 1, text, speaker: null }], peaks: [],
  })

  it('takes a correction, and keeps it out of the cut history', () => {
    const state = run(loaded(two), { type: 'setTranscript', transcript: transcript('fixed') })
    expect(state.transcripts['a.mp4'].words[0].text).toBe('fixed')
    expect(state).toMatchObject({ past: [], dirty: false })
  })

  it('takes what was read from disk, dropping a clip whose transcript has gone', () => {
    const had = run(loaded(two), { type: 'refreshed', transcripts: { 'a.mp4': transcript('one') } })
    expect(had.transcripts['a.mp4'].words[0].text).toBe('one')
    expect(run(had, { type: 'refreshed', transcripts: { 'a.mp4': null } }).transcripts).toEqual({})
  })

  it('keeps the notice about a lost correction while cuts.txt is edited and saved', () => {
    const failed = run(loaded(two), { type: 'saveFailed', what: 'transcript', message: 'changed on disk' })
    const edited = run(failed, removeFirst)
    expect(run(edited, { type: 'saved', doc: edited.doc, modified: 5 }).saveError?.what).toBe('transcript')
    expect(run(failed, { type: 'setTranscript', transcript: transcript('again') }).saveError).toBeNull()
  })
})

it('keeps transcripts of clips named like object keys as ordinary entries', () => {
  const transcript: Transcript = { version: 1, clip: '__proto__', size: 1, language: null, words: [], peaks: [] }
  const added = projectReducer(loaded(two), { type: 'refreshed', transcripts: { ['__proto__']: transcript } })
  expect(Object.keys(added.transcripts)).toEqual(['__proto__'])
  expect(Object.getPrototypeOf(added.transcripts)).toBe(Object.prototype)
  const gone = projectReducer(added, { type: 'refreshed', transcripts: { ['__proto__']: null } })
  expect(Object.keys(gone.transcripts)).toEqual([])
})

describe('layers', () => {
  const title = (id: string, text = id): TitleLayer => ({ id, file: 'a.mp4', start: 0, end: 1, kind: 'title', text, subtitle: null, style: 'headline' })
  const withLayers = () =>
    projectReducer(initialState, {
      type: 'loaded', storeName: 'trip', cuts: { text: two, modified: 100 }, settings: null, summary: null, clips: [],
      renderUrl: null, layers: { layers: [title('t')], modified: 50 },
    })
  const add: ProjectAction = { type: 'setLayers', layers: [title('t'), title('u')] }
  const removeCut: ProjectAction = { type: 'edit', edit: { op: 'remove', index: 0 } }
  const outside = (layers: Layer[] | null, modified = 70): ProjectAction =>
    ({ type: 'externalLayers', read: layers && { layers, modified } })
  const all = (state: ProjectState, ...actions: ProjectAction[]) => actions.reduce(projectReducer, state)
  const ids = (state: ProjectState) => state.layers.map((layer) => layer.id)

  it('undoes and redoes layers and cuts in the order they were made', () => {
    let state = all(withLayers(), add, removeCut, { type: 'setLayers', layers: [] })
    state = all(state, { type: 'undo' })
    expect([ids(state), state.doc.cuts.length]).toEqual([['t', 'u'], 1])
    state = all(state, { type: 'undo' })
    expect([ids(state), state.doc.cuts.length]).toEqual([['t', 'u'], 2])
    state = all(state, { type: 'undo' })
    expect([ids(state), state.doc.cuts.length]).toEqual([['t'], 2])
    state = all(state, { type: 'redo' }, { type: 'redo' }, { type: 'redo' })
    expect([ids(state), state.doc.cuts.length]).toEqual([[], 1])
  })

  it('writes only the file that changed', () => {
    expect(all(withLayers(), add)).toMatchObject({ layersDirty: true, dirty: false })
    expect(all(withLayers(), removeCut, { type: 'undo' })).toMatchObject({ layersDirty: false, dirty: true })
  })

  it('is saved, unless another change was made meanwhile', () => {
    const added = all(withLayers(), add)
    expect(all(added, { type: 'layersSaved', layers: added.layers, modified: 60 })).toMatchObject({ layersDirty: false, layersModified: 60 })
    const again = all(added, { type: 'setLayers', layers: [] }, { type: 'layersSaved', layers: added.layers, modified: 60 })
    expect(again).toMatchObject({ layersDirty: true, layersModified: 60 })
  })

  it('keeps a failed save until a retry or another change', () => {
    const failed = all(withLayers(), add, { type: 'saveFailed', what: 'layers', message: 'disk full' })
    expect(failed).toMatchObject({ layersSaveError: 'disk full', saveError: null })
    expect(all(failed, { type: 'retrySave' }).layersSaveError).toBeNull()
    expect(all(failed, { type: 'setLayers', layers: [] }).layersSaveError).toBeNull()
  })

  it('loads a change made outside when nothing is unsaved, and undo can not bring the old list back', () => {
    const state = all(withLayers(), add, { type: 'layersSaved', layers: add.layers, modified: 60 }, outside([title('z')]))
    expect(ids(state)).toEqual(['z'])
    expect(state).toMatchObject({ layersModified: 70, layersDirty: false, past: [] })
  })

  it('asks when the file changed under unsaved changes, and takes the chosen one', () => {
    const state = all(withLayers(), add, outside([title('z')]))
    expect(ids(state)).toEqual(['t', 'u'])
    expect(state.layersConflict).toMatchObject({ modified: 70 })
    expect(all(state, { type: 'setLayers', layers: [] })).toBe(state)
    expect(all(state, { type: 'undo' })).toBe(state)
    expect(all(state, { type: 'resolveLayersConflict', choice: 'keep' })).toMatchObject({ layersModified: 70, layersDirty: true, layersConflict: null })
    const reloaded = all(state, { type: 'resolveLayersConflict', choice: 'reload' })
    expect(ids(reloaded)).toEqual(['z'])
    expect(reloaded).toMatchObject({ layersDirty: false, layersConflict: null, past: [] })
  })

  it('keeps the layers on screen when the file is deleted, and asks', () => {
    const state = all(withLayers(), outside(null))
    expect(ids(state)).toEqual(['t'])
    expect(state.layersConflict).toMatchObject({ modified: null, clean: true })
    expect(all(state, outside([title('z')], 90)).layers.map((l) => l.id)).toEqual(['z'])
    expect(all(state, { type: 'resolveLayersConflict', choice: 'keep' })).toMatchObject({ layersModified: null, layersDirty: true })
    expect(all(state, { type: 'resolveLayersConflict', choice: 'reload' }).layers).toEqual([])
  })

  it('never changes a file it can not read, but still edits the cuts', () => {
    const state = all(withLayers(), { type: 'externalLayers', error: 'layers.json is not valid JSON' })
    expect(ids(state)).toEqual(['t'])
    expect(all(state, add)).toBe(state)
    const cut = all(state, removeCut, { type: 'undo' })
    expect(cut.doc.cuts).toHaveLength(2)
    expect(all(state, outside([title('t')], 50)).layersError).toBeNull()
  })
})
