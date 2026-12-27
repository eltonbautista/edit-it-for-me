import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { withLook } from '../core/look'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Layer } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { OptionsPanel } from './OptionsPanel'

/** Every group's options at once, as with all of them open. */
const AllOptions = () => (['cleanup', 'look', 'sound', 'export'] as const).map((part) => <OptionsPanel key={part} part={part} />)

const show = (settings = DEFAULT_SETTINGS) => renderWithProject(<AllOptions />, loadedState(null, { settings }))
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

  it('turns Studio Sound on, and says it is heard after rendering', async () => {
    const { dispatch } = show()
    const box = screen.getByRole('checkbox', { name: 'Studio Sound' })
    expect(box).not.toBeChecked()
    expect(box).toHaveAccessibleDescription('Cleans up voices. You hear it after rendering, not in the preview.')
    await userEvent.click(box)
    expect(dispatch).toHaveBeenLastCalledWith(changed({ studioSound: true }))
  })

  it('turns captions and face-following on and off', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Burn in captions' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keep faces in frame' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reframe: false }))
  })

  it('shows the caption style, position and colour only with captions on', () => {
    show()
    for (const label of ['Caption style', 'Caption position', 'Highlight colour']) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument()
    }
  })

  it('chooses how captions look', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, captions: true })
    await userEvent.selectOptions(screen.getByLabelText('Caption style'), 'highlight')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true, captionStyle: 'highlight' }))
    await userEvent.selectOptions(screen.getByLabelText('Caption position'), 'top')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true, captionPosition: 'top' }))
    fireEvent.change(screen.getByLabelText('Highlight colour'), { target: { value: '#00ff00' } })
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true, captionColor: '#00ff00' }))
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

  it('places cuts at song times typed in minutes and seconds, and goes back to automatic when emptied', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3' })
    await userEvent.type(screen.getByLabelText('Cut at song times'), '0:12, 0:21.5')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', cutTimes: [12, 21.5] }))
  })

  it('shows existing cut times and clears them', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3', cutTimes: [12, 81.5] })
    const box = screen.getByLabelText('Cut at song times')
    expect(box).toHaveValue('0:12, 1:21.5')
    await userEvent.clear(box)
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ music: 'song.mp3', cutTimes: [] }))
  })

  it('says what is wrong with cut times instead of saving them', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3' })
    await userEvent.type(screen.getByLabelText('Cut at song times'), '0:20, 0:12')
    await userEvent.tab()
    expect(screen.getByRole('alert')).toHaveTextContent('0:12 comes after 0:20')
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('only offers cut times once there is music', () => {
    show()
    expect(screen.queryByLabelText('Cut at song times')).not.toBeInTheDocument()
  })

  it('names a voiceover file, then offers where in the reel it starts', async () => {
    const { dispatch } = show()
    expect(screen.queryByLabelText('Voiceover starts at (s)')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Voiceover file'), 'me.m4a')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ voiceover: 'me.m4a' }))
  })

  it.each([
    ['Shape', '16:9', { aspect: '16:9' }],
    ['Size', '2160', { resolution: 2160 }],
    ['Frame rate', '24', { fps: 24 }],
    ['First cut', 'highlights', { firstCut: 'highlights' }],
  ])('chooses the %s', async (label, value, patch) => {
    const { dispatch } = show()
    await userEvent.selectOptions(screen.getByLabelText(label), value)
    expect(dispatch).toHaveBeenLastCalledWith(changed(patch))
  })

  it('sets how many people speak, or turns finding them off', async () => {
    const { dispatch } = show()
    const speakers = screen.getByLabelText('Speakers')
    expect(speakers).toHaveDisplayValue('Work it out')
    await userEvent.selectOptions(speakers, 'Off')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ speakers: 1 }))
    await userEvent.selectOptions(speakers, '3')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ speakers: 3 }))
    expect(screen.getByText('Used when a clip is first transcribed.')).toBeInTheDocument()
  })

  it('goes back to working it out, and keeps an unusual number from the file', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, speakers: 12 })
    expect(screen.getByLabelText('Speakers')).toHaveDisplayValue('12')
    await userEvent.selectOptions(screen.getByLabelText('Speakers'), 'Work it out')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ speakers: null }))
  })

  it('names the spoken language, and goes back to automatic when emptied', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Language'), 'fr')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ language: 'fr' }))
  })

  it('saves a language code in lower case', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Language'), 'EN')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ language: 'en' }))
  })

  it('does not save a language written as a word, and says how to write it', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Language'), 'English')
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('short code such as en')
  })

  it('points out a bad language already in the settings file', () => {
    show({ ...DEFAULT_SETTINGS, language: 'English' })
    expect(screen.getByRole('alert')).toHaveTextContent('short code such as en')
  })

  it('clears a language that was set', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, language: 'fr' })
    await userEvent.clear(screen.getByLabelText('Language'))
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ language: null }))
  })

  it('sets the voiceover start, never before the beginning', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, voiceover: 'me.m4a' })
    const start = screen.getByLabelText('Voiceover starts at (s)')
    await userEvent.clear(start)
    await userEvent.type(start, '2.5')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ voiceover: 'me.m4a', voiceoverStart: 2.5 }))
  })
})

describe('OptionsPanel: boxes', () => {
  it.each(['Music file', 'Narration voice', 'Voiceover file'])('saves %s on Enter, keeping the focus', async (label) => {
    const { dispatch } = show()
    const field = screen.getByLabelText(label)
    await userEvent.type(field, 'x{Enter}')
    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(field).toHaveFocus()
  })

  it.each([
    ['Silence threshold (dB)', '5', { silenceDb: 0 }],
    ['Shortest pause (s)', '-1', { minSilence: 0 }],
    ['Music volume', '-0.5', { musicVolume: 0 }],
  ])('keeps %s within its bounds', async (label, typed, patch) => {
    const settings = { ...DEFAULT_SETTINGS, removeSilence: true, music: 'song.mp3' }
    const { dispatch } = show(settings)
    await userEvent.clear(screen.getByLabelText(label))
    await userEvent.type(screen.getByLabelText(label), `${typed}{Enter}`)
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'setSettings', settings: { ...settings, ...patch } })
  })

  it('does not round song times written by hand when the box is only passed through', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, music: 'song.mp3', cutTimes: [1.2345] })
    await userEvent.click(screen.getByLabelText('Cut at song times'))
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
  })
})

describe('OptionsPanel: background', () => {
  const box = () => screen.getByRole('combobox', { name: 'Background' })
  const withMedia = (media: string[], background: string | null = null) =>
    renderWithProject(<AllOptions />, loadedState(null, { media, settings: { ...DEFAULT_SETTINGS, background } }))

  it('offers to keep, blur or colour it, and the pictures in the folder but not its videos', () => {
    withMedia(['broll.mp4', 'room.png'])
    expect([...box().querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Keep it', 'Blur it', 'A colour', 'room.png'])
    expect(box()).toHaveValue('')
    expect(box()).toHaveAccessibleDescription(/after rendering.*hair/i)
  })

  it('turns on the blur, a colour or a picture, and off again', async () => {
    const { dispatch } = withMedia(['room.png'])
    await userEvent.selectOptions(box(), 'blur')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ background: 'blur' }))
    await userEvent.selectOptions(box(), 'A colour')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ background: '#1f3a5f' }))
    await userEvent.selectOptions(box(), 'room.png')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ background: 'room.png' }))
  })

  it('shows the colour box only for a colour', () => {
    withMedia([], 'blur')
    expect(screen.queryByLabelText('Background colour')).not.toBeInTheDocument()
  })

  it('changes the colour', () => {
    const { dispatch } = withMedia([], '#20C040')
    expect(box()).toHaveValue('#20C040')
    fireEvent.change(screen.getByLabelText('Background colour'), { target: { value: '#ff0000' } })
    expect(dispatch).toHaveBeenLastCalledWith(changed({ background: '#ff0000' }))
  })

  it('turns it off', async () => {
    const { dispatch } = withMedia([], 'blur')
    await userEvent.selectOptions(box(), '')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ background: null }))
  })

  it('takes a picture whose name starts with # for a picture', () => {
    withMedia(['#1 room.png'], '#1 room.png')
    expect(box()).toHaveValue('#1 room.png')
    expect(screen.queryByLabelText('Background colour')).not.toBeInTheDocument()
  })

  it('keeps showing a picture that is no longer in the folder', () => {
    withMedia([], 'gone.png')
    expect(box()).toHaveValue('gone.png')
    expect(screen.getByRole('option', { name: 'gone.png (missing)' })).toBeInTheDocument()
  })

  it('says how to get a picture when the folder has none', () => {
    withMedia(['broll.mp4'])
    expect(box()).toHaveAccessibleDescription(/put it in the folder/)
  })
})


describe('OptionsPanel: the creator look', () => {
  const above = () => screen.getByRole('button', { name: 'Graphics above your head' })
  const behind = () => screen.getByRole('button', { name: 'Graphics behind you' })

  it('sets everything it needs with one press', async () => {
    const { dispatch } = show()
    expect(screen.getByRole('group', { name: 'Creator look' })).toHaveAccessibleDescription(/captions.*opening title.*zooms.*pauses.*graphics/i)
    await userEvent.click(above())
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'setSettings', settings: withLook(DEFAULT_SETTINGS, 'above') })
    await userEvent.click(behind())
    expect(dispatch).toHaveBeenLastCalledWith({ type: 'setSettings', settings: withLook(DEFAULT_SETTINGS, 'behind') })
  })

  it('says which one is on', () => {
    show(withLook(DEFAULT_SETTINGS, 'behind'))
    expect(above()).toHaveAttribute('aria-pressed', 'false')
    expect(behind()).toHaveAttribute('aria-pressed', 'true')
  })

  it('shows captions a few words at a time, when there are captions', async () => {
    show().unmount()
    expect(screen.queryByLabelText('Caption length')).not.toBeInTheDocument()
    const { dispatch } = show({ ...DEFAULT_SETTINGS, captions: true })
    await userEvent.selectOptions(screen.getByLabelText('Caption length'), 'A few words')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ captions: true, captionLength: 'short' }))
  })

  it('opens with a title, the first thing said unless it is written', async () => {
    const { dispatch, unmount } = show()
    expect(screen.queryByLabelText('Words of the opening title')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Opening title' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ hook: '' }))
    unmount()

    const on = show({ ...DEFAULT_SETTINGS, hook: '' })
    const words = screen.getByLabelText('Words of the opening title')
    await userEvent.click(words)
    await userEvent.tab()
    expect(on.dispatch).not.toHaveBeenCalled()
    await userEvent.type(words, ' Three tools{Enter}')
    expect(on.dispatch).toHaveBeenLastCalledWith(changed({ hook: 'Three tools' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Opening title' }))
    expect(on.dispatch).toHaveBeenLastCalledWith(changed({ hook: null }))
  })

  it('goes back to the first thing said when the title is emptied, and takes none that is too long', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, hook: 'Mine' })
    const words = screen.getByLabelText('Words of the opening title')
    await userEvent.clear(words)
    await userEvent.type(words, '{Enter}')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ hook: '' }))
    dispatch.mockClear()
    fireEvent.change(words, { target: { value: 'x'.repeat(101) } })
    await userEvent.type(words, '{Enter}')
    expect(dispatch).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('100')
  })

  it('places pictures and graphics by themselves, or none', async () => {
    const { dispatch } = show({ ...DEFAULT_SETTINGS, popups: 'above' })
    const box = screen.getByRole('combobox', { name: 'Pictures and graphics' })
    expect(box).toHaveValue('above')
    expect(box).toHaveAccessibleDescription(/when the video is rendered.*named/i)
    await userEvent.selectOptions(box, 'Behind you')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ popups: 'behind' }))
    await userEvent.selectOptions(box, 'None by themselves')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ popups: 'off' }))
  })

  it('zooms between sentences', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Zoom between sentences' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ zoomCuts: true }))
  })

  it('does not offer the drawings of graphics as a background', () => {
    const layers: Layer[] = [{ id: 'g', file: 'a.mp4', start: 0, end: 2, kind: 'media', media: 'graphics/card-1.png', from: 0, placement: 'popup',
      card: { look: 'words', lines: ['Hi'] } } as Layer]
    renderWithProject(<AllOptions />, loadedState(null, { layers, media: ['graphics/card-1.png', 'room.png'] }))
    const background = screen.getByRole('combobox', { name: 'Background' })
    expect([...background.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Keep it', 'Blur it', 'A colour', 'room.png'])
  })
})
