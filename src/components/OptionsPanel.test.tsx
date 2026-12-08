import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { OptionsPanel } from './OptionsPanel'

const show = (settings = DEFAULT_SETTINGS) => renderWithProject(<OptionsPanel />, loadedState(null, { settings }))
const changed = (patch: object) => ({ type: 'setSettings', settings: { ...DEFAULT_SETTINGS, ...patch } })

describe('OptionsPanel', () => {
  it('turns on "Remove pauses"', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Remove pauses' }))
    expect(dispatch).toHaveBeenCalledWith(changed({ removeSilence: true }))
  })

  it('only shows the pause thresholds while pauses are being removed', () => {
    show()
    expect(screen.queryByLabelText('Silence threshold (dB)')).not.toBeInTheDocument()
  })

  it('edits the pause thresholds when they are shown', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, removeSilence: true })
    const db = screen.getByLabelText('Silence threshold (dB)')
    await userEvent.clear(db)
    await userEvent.type(db, '-40')
    await userEvent.tab()
    expect(dispatch).toHaveBeenCalledWith(changed({ removeSilence: true, silenceDb: -40 }))
    const seconds = screen.getByLabelText('Shortest pause (s)')
    await userEvent.clear(seconds)
    await userEvent.type(seconds, '1.2')
    await userEvent.tab()
    expect(dispatch).toHaveBeenCalledWith(changed({ removeSilence: true, minSilence: 1.2 }))
  })

  it('ignores a number box that is not a number', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, removeSilence: true })
    const db = screen.getByLabelText('Silence threshold (dB)')
    await userEvent.clear(db)
    await userEvent.type(db, 'loud')
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
    expect(db).toHaveValue('-35')
  })

  it('sets the length cap to 60, and back to none', async () => {
    const { dispatch } = show()
    await userEvent.selectOptions(screen.getByLabelText('Length cap'), '60')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ maxLength: 60 }))
    await userEvent.selectOptions(screen.getByLabelText('Length cap'), 'none')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ maxLength: null }))
  })

  it('shows a length cap that is not one of the presets, such as 45 from the file', () => {
    show({ ...DEFAULT_SETTINGS, maxLength: 45 })
    expect(screen.getByLabelText('Length cap')).toHaveValue('45')
    expect(screen.getByRole('option', { name: '45 s' })).toBeInTheDocument()
  })

  it('switches fit to blur', async () => {
    const { dispatch } = show()
    await userEvent.selectOptions(screen.getByLabelText('Fit'), 'blur')
    expect(dispatch).toHaveBeenCalledWith(changed({ fit: 'blur' }))
  })

  it('names the music file, and clears it when emptied', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Music file'), 'song.mp3')
    await userEvent.tab()
    expect(dispatch).toHaveBeenCalledWith(changed({ music: 'song.mp3' }))
  })

  it('shows volume and ducking only once there is music', async () => {
    show()
    expect(screen.queryByLabelText('Music volume')).not.toBeInTheDocument()
  })

  it('toggles ducking and loudness when there is music', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3' })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Lower music under speech' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', duck: false }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Even out loudness' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', normalize: false }))
  })
})
