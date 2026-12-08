import { createContext, useContext } from 'react'
import type { Dispatch } from 'react'
import type { ProjectAction, ProjectState } from './projectReducer'

export interface ProjectApi {
  state: ProjectState
  dispatch: Dispatch<ProjectAction>
  /** Shows the browser's folder picker (call from a click). */
  openFolder(): Promise<void>
  /** Reopens a folder from the recent list, asking for permission again if it lapsed (call from a click). */
  reopenRecent(name: string): Promise<void>
}

export const ProjectContext = createContext<ProjectApi | null>(null)

/** Like Vue's inject(): reads the nearest ProjectProvider, and fails loudly when there is none. */
export function useProject(): ProjectApi {
  const api = useContext(ProjectContext)
  if (!api) throw new Error('useProject must be used inside <ProjectProvider>')
  return api
}
