import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { ConflictBanner } from './ConflictBanner'
import { ErrorBanner } from './ErrorBanner'

describe('ConflictBanner', () => {
  const conflicted = loadedState('a.mp4 1 2\n', { conflict: { diskText: 'b.mp4 1 2\n', diskModified: 2 }, dirty: true })

  it('shows nothing when there is no conflict', () => {
    renderWithProject(<ConflictBanner />, loadedState('a.mp4 1 2\n'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('explains the conflict', () => {
    renderWithProject(<ConflictBanner />, conflicted)
    expect(screen.getByRole('alert')).toHaveTextContent('cuts.txt changed on disk')
  })

  it('reloads the disk version', async () => {
    const { dispatch } = renderWithProject(<ConflictBanner />, conflicted)
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'resolveConflict', choice: 'reload' })
  })

  it('keeps my version', async () => {
    const { dispatch } = renderWithProject(<ConflictBanner />, conflicted)
    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'resolveConflict', choice: 'keep' })
  })
})

describe('ErrorBanner', () => {
  it('shows nothing without errors', () => {
    renderWithProject(<ErrorBanner errors={[]} />, loadedState(null))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('lists each error as "Line N: message" and says the file is read-only', () => {
    renderWithProject(<ErrorBanner errors={[{ line: 3, message: 'Bad time' }, { line: 7, message: 'No clip' }]} />, loadedState(null))
    expect(screen.getByText('Line 3: Bad time')).toBeInTheDocument()
    expect(screen.getByText('Line 7: No clip')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/read-only/i)
  })
})
