import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { CommandBox } from './CommandBox'

describe('CommandBox', () => {
  it('shows the command for the default settings', () => {
    renderWithProject(<CommandBox />, loadedState(null))
    expect(screen.getByText('python reel_maker.py trip -o trip/reel.mp4 --cuts trip/cuts.txt')).toBeInTheDocument()
  })

  it('follows the settings', () => {
    renderWithProject(<CommandBox />, loadedState(null, { settings: { ...DEFAULT_SETTINGS, fit: 'blur', maxLength: 60 } }))
    expect(screen.getByText(/--fit blur .*--max-length 60$/)).toBeInTheDocument()
  })

  it('copies the command to the clipboard', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(write).toHaveBeenCalledWith('python reel_maker.py trip -o trip/reel.mp4 --cuts trip/cuts.txt')
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })

  it('says so when the browser refuses to copy', async () => {
    const user = userEvent.setup()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    renderWithProject(<CommandBox />, loadedState(null))
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByText("Couldn't copy: select the command and copy it by hand")).toBeInTheDocument()
  })
})
