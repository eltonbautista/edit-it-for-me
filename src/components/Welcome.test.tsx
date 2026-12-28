import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProjectProvider } from '../state/ProjectProvider'
import { listRecents, saveRecent } from '../store/recents'
import { renderWithProject, loadedState } from '../test/renderWithProject'
import { Welcome } from './Welcome'

afterEach(() => vi.unstubAllGlobals())

describe('Welcome', () => {
  it('tells people to use a Chromium browser, with no button, when folders cannot be opened', () => {
    vi.stubGlobal('showDirectoryPicker', undefined)
    renderWithProject(<Welcome />, loadedState(null))
    expect(screen.getByText(/Chromium/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open folder' })).not.toBeInTheDocument()
  })

  it('opens a folder', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn())
    const { api } = renderWithProject(<Welcome />, loadedState(null))
    await userEvent.click(screen.getByRole('button', { name: 'Open folder' }))
    expect(api.openFolder).toHaveBeenCalled()
  })

  it('lists recent folders and reopens one', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn())
    await saveRecent({ name: 'kampot-trip' } as FileSystemDirectoryHandle)
    const { api } = renderWithProject(<Welcome />, loadedState(null))
    await userEvent.click(await screen.findByRole('button', { name: 'kampot-trip' }))
    expect(api.reopenRecent).toHaveBeenCalledWith(expect.objectContaining({ name: 'kampot-trip' }))
  })

  it('removes a folder from the list, saying nothing in it is deleted', async () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn())
    await saveRecent({ name: 'oslo' } as FileSystemDirectoryHandle)
    const { api } = renderWithProject(<Welcome />, loadedState(null))
    await userEvent.click(await screen.findByRole('button', { name: 'Remove oslo from recent folders (nothing in it is deleted)' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Removed oslo from this list. Nothing in the folder was deleted.')
    expect(screen.queryByRole('button', { name: 'oslo' })).not.toBeInTheDocument()
    expect((await listRecents()).map((recent) => recent.name)).not.toContain('oslo')
    expect(api.reopenRecent).not.toHaveBeenCalled()
  })

  it('works inside the real provider before any folder is open', () => {
    vi.stubGlobal('showDirectoryPicker', vi.fn())
    render(<ProjectProvider store={undefined}><Welcome /></ProjectProvider>)
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeInTheDocument()
  })
})
