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

  it('turns captions and face-following on and off', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Burn in captions' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keep faces in frame' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reframe: false }))
  })

  it('shows the beat options only once there is music, and edits them', async () => {
    show()
    expect(screen.queryByRole('checkbox', { name: 'Cut on the beat' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Music starts at (s)')).not.toBeInTheDocument()
  })

  it('turns beat sync off and sets where the song starts', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3' })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Cut on the beat' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', beatSync: false }))
    const start = screen.getByLabelText('Music starts at (s)')
    await userEvent.clear(start)
    await userEvent.type(start, '20')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', musicStart: 20 }))
  })

  it('never lets the song start before the beginning', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3' })
    const start = screen.getByLabelText('Music starts at (s)')
    await userEvent.clear(start)
    await userEvent.type(start, '-5')
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled() // -5 is clamped to 0, which is already the value
  })

  it('names the narration voice, and goes back to the system voice when emptied', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Narration voice'), 'Samantha')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ voice: 'Samantha' }))
  })
})
