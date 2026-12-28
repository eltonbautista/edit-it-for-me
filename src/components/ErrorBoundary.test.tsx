import { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { MemoryStore } from '../store/MemoryStore'
import { ProjectProvider } from '../state/ProjectProvider'
import { useProject } from '../state/useProject'
import type { ProjectApi } from '../state/useProject'
import { ErrorBoundary } from './ErrorBoundary'

let api: ProjectApi
/** Stands for any screen: throws once the edit has one cut. */
function Screen() {
  const current = useProject()
  useEffect(() => {
    api = current
  })
  if (current.state.doc.cuts.length === 1) throw new Error('boom')
  return <p>{current.state.phase}</p>
}

it('says what happened in place of the screen, and the edit that was waiting is still written', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = new MemoryStore({ name: 'trip', files: { 'cuts.txt': 'a.mp4 1 2\nb.mp4 3 4\n' } })
  render(
    <ProjectProvider store={store}>
      <ErrorBoundary>
        <Screen />
      </ErrorBoundary>
    </ProjectProvider>,
  )
  await screen.findByText('ready')
  act(() => api.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
  expect(screen.getByRole('alert')).toHaveTextContent('boom')
  expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
  await vi.waitFor(async () => expect((await store.readCuts())?.text).toBe('b.mp4 3 4\n'))
  vi.restoreAllMocks()
})
