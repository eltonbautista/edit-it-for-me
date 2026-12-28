import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { ConflictBanner } from './ConflictBanner'
import { ErrorBanner } from './ErrorBanner'
import { FileProblemBanner } from './FileProblemBanner'
import { SaveErrorBanner } from './SaveErrorBanner'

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

  it('says when cuts.txt was deleted rather than changed', () => {
    renderWithProject(<ConflictBanner />, loadedState('a.mp4 1 2\n', { conflict: { diskText: '', diskModified: null }, dirty: true }))
    expect(screen.getByRole('alert')).toHaveTextContent('cuts.txt was deleted on disk')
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

describe('SaveErrorBanner', () => {
  it('shows nothing when saving works', () => {
    renderWithProject(<SaveErrorBanner />, loadedState(null))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says cuts.txt was not saved, why, and offers Retry', async () => {
    const state = loadedState(null, { saveError: { what: 'cuts', message: 'disk full' } })
    const { dispatch } = renderWithProject(<SaveErrorBanner />, state)
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save cuts.txt: disk full")
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'retrySave' })
  })

  it('says which transcript was not saved, and offers Retry', async () => {
    const saveError = { what: 'transcript' as const, message: 'transcripts/a.mp4.json (disk full)', retry: true as const }
    const { dispatch } = renderWithProject(<SaveErrorBanner />, loadedState(null, { saveError }))
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save the transcript correction: transcripts/a.mp4.json (disk full)")
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'retrySave' })
  })

  it('offers no Retry when the correction was lost to a change on disk', () => {
    renderWithProject(<SaveErrorBanner />, loadedState(null, { saveError: { what: 'transcript', message: 'changed on disk' } }))
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('says a settings save failed, without a Retry', () => {
    renderWithProject(<SaveErrorBanner />, loadedState(null, { saveError: { what: 'settings', message: 'no permission' } }))
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't save the options: no permission")
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })
})

describe('FileProblemBanner', () => {
  it('shows nothing when both files are fine', () => {
    renderWithProject(<FileProblemBanner />, loadedState(null))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('explains an invalid settings file and offers to replace it with the defaults', async () => {
    const { dispatch } = renderWithProject(<FileProblemBanner />, loadedState(null, { settingsError: 'reel.settings.json: "fit" must be crop or blur' }))
    expect(screen.getByRole('alert')).toHaveTextContent('"fit" must be crop or blur')
    expect(screen.getByRole('alert')).toHaveTextContent(/not saved/i)
    await userEvent.click(screen.getByRole('button', { name: 'Use defaults and overwrite' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'clearSettingsError' })
  })

  it('mentions an invalid summary without blocking anything', () => {
    renderWithProject(<FileProblemBanner />, loadedState(null, { summaryError: 'summary.json: bad' }))
    expect(screen.getByRole('alert')).toHaveTextContent('summary.json: bad')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})
