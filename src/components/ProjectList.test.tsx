import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IDBFactory } from 'fake-indexeddb'
import { listRecents, saveRecent } from '../store/recents'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { ProjectList } from './ProjectList'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})

describe('ProjectList', () => {
  it('removes a folder from the list with its own button', async () => {
    await saveRecent({ name: 'oslo' } as FileSystemDirectoryHandle)
    await saveRecent({ name: 'trip' } as FileSystemDirectoryHandle)
    renderWithProject(<ProjectList />, loadedState(null))
    await userEvent.click(await screen.findByRole('button', { name: 'Remove oslo from recent folders (nothing in it is deleted)' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Removed oslo from this list. Nothing in the folder was deleted.')
    expect(screen.queryByRole('button', { name: 'oslo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'trip' })).toBeInTheDocument()
    expect((await listRecents()).map((recent) => recent.name)).toEqual(['trip'])
  })
})
