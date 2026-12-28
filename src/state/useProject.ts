import { createContext, useContext } from 'react'
import type { Dispatch, RefObject } from 'react'
import type { ProjectStore } from '../store/ProjectStore'
import type { Recent } from '../store/recents'
import type { ProjectAction, ProjectState } from './projectReducer'

export interface ProjectApi {
  state: ProjectState
  dispatch: Dispatch<ProjectAction>
  /** The open folder, or null on the welcome screen. Components that need files (clip URLs) go through it. */
  store: ProjectStore | null
  /** Shows the browser's folder picker (call from a click). */
  openFolder(): Promise<void>
  /**
   * Reopens a folder from the recent list, asking for permission again if it lapsed (call from a click).
   * Does nothing for the folder already open. Failures show as state.openError.
   */
  reopenRecent(recent: Omit<Recent, 'id'>): Promise<void>
  /**
   * Opens a short of this folder, or the main video (null), once everything unsaved is written. When something can't
   * be, the version stays and state.openError says why.
   */
  openVersion(name: string | null): Promise<void>
  /** Set by openVersion, for the menu to take the focus back when the new version has opened. */
  focusVersionRef: RefObject<boolean>
}

export const ProjectContext = createContext<ProjectApi | null>(null)

/** Like Vue's inject(): reads the nearest ProjectProvider, and fails loudly when there is none. */
export function useProject(): ProjectApi {
  const api = useContext(ProjectContext)
  if (!api) throw new Error('useProject must be used inside <ProjectProvider>')
  return api
}
