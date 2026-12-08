import { createContext, useContext } from 'react'
import type { Dispatch } from 'react'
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
  reopenRecent(recent: Recent): Promise<void>
}

export const ProjectContext = createContext<ProjectApi | null>(null)

/** Like Vue's inject(): reads the nearest ProjectProvider, and fails loudly when there is none. */
export function useProject(): ProjectApi {
  const api = useContext(ProjectContext)
  if (!api) throw new Error('useProject must be used inside <ProjectProvider>')
  return api
}
