import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { projectReducer, initialState } from '../state/projectReducer'
import type { ProjectAction, ProjectState } from '../state/projectReducer'
import type { ProjectStore } from '../store/ProjectStore'
import { ProjectContext } from '../state/useProject'

/** A project state as if `cutsText` was just loaded, with optional overrides (e.g. durations). */
export function loadedState(cutsText: string | null, overrides: Partial<ProjectState> = {}): ProjectState {
  const state = projectReducer(initialState, {
    type: 'loaded', storeName: 'trip', cuts: cutsText === null ? null : { text: cutsText, modified: 1 },
    settings: null, summary: null, clips: [], renderUrl: null,
  })
  return { ...state, ...overrides }
}

/** Renders `ui` with a fixed project state and a spy for dispatch, no store or timers involved. */
export function renderWithProject(ui: ReactElement, state: ProjectState, store: ProjectStore | null = null) {
  const dispatch = vi.fn<(action: ProjectAction) => void>()
  const api = {
    state, dispatch, store, openFolder: vi.fn(async () => {}), reopenRecent: vi.fn(async () => {}), openVersion: vi.fn(async () => {}),
    focusVersionRef: { current: false },
  }
  const result = render(<ProjectContext.Provider value={api}>{ui}</ProjectContext.Provider>)
  return { ...result, dispatch, api }
}
