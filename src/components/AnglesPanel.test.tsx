import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useReducer } from 'react'
import { DEFAULT_SETTINGS } from '../core/types'
import type { ReelSettings, Transcript } from '../core/types'
import { projectReducer } from '../state/projectReducer'
import type { ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { loadedState } from '../test/renderWithProject'
import { AnglesPanel } from './AnglesPanel'

const transcript = (clip: string, ...speakers: string[]): Transcript => ({
  version: 1, clip, size: 1, language: 'en', peaks: [],
  words: speakers.map((speaker, i) => ({ start: i, end: i + 0.8, text: 'word', speaker })),
})
const transcripts = { 'host.mp4': transcript('host.mp4', 'Speaker 1', 'Speaker 2') }
const CLIPS = ['guest.mp4', 'host.mp4', 'wide.mp4']

let state: ProjectState
let send: (settings: ReelSettings) => void
const sent: ReelSettings[] = []

function Harness({ initial }: { initial: ProjectState }) {
  const [current, dispatch] = useReducer(projectReducer, initial)
  useEffect(() => {
    state = current
    send = (settings) => act(() => dispatch({ type: 'setSettings', settings }))
  })
  const api = {
    state: current, store: null, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false },
    dispatch: (action: Parameters<typeof dispatch>[0]) => {
      if (action.type === 'setSettings') sent.push(action.settings)
      dispatch(action)
    },
  }
  return (
    <ProjectContext.Provider value={api}>
      <AnglesPanel />
    </ProjectContext.Provider>
  )
}

function setup(overrides: Partial<ProjectState> = {}, settings: Partial<ReelSettings> = {}, cuts = 'host.mp4 0 9\n') {
  const user = userEvent.setup()
  const initial = loadedState(cuts, { clips: CLIPS, transcripts, settings: { ...DEFAULT_SETTINGS, ...settings }, ...overrides })
  const view = render(<Harness initial={initial} />)
  return { user, view }
}

const tick = (name: string) => screen.getByRole('checkbox', { name })
const main = () => screen.getByRole('combobox', { name: 'Main camera' })
const who = (name: string) => screen.getByRole('combobox', { name: `Who is on ${name}` })
const layout = () => screen.getByRole('combobox', { name: 'Layout' })
const panel = () => screen.getByRole('region', { name: 'Cameras' })
const two = { angles: [{ file: 'host.mp4', speaker: 'Speaker 1' }, { file: 'guest.mp4', speaker: 'Speaker 2' }] }

beforeEach(() => {
  sent.length = 0
})

describe('AnglesPanel', () => {
  it('is not there with one clip and no cameras chosen', () => {
    setup({ clips: ['host.mp4'] })
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('says what it needs', () => {
    setup()
    expect(panel()).toHaveTextContent('recorded the same conversation')
    expect(panel()).toHaveTextContent('its own sound')
    expect(panel()).toHaveTextContent('show after rendering')
  })

  it('writes nothing for one camera, and both once there are two, the edit\'s clip as the main one', async () => {
    const { user } = setup()
    await user.click(tick('guest.mp4'))
    expect(tick('guest.mp4')).toBeChecked()
    expect(sent).toEqual([])
    await user.click(tick('host.mp4'))
    expect(sent).toEqual([{ ...DEFAULT_SETTINGS, angles: [{ file: 'host.mp4', speaker: null }, { file: 'guest.mp4', speaker: null }] }])
    expect(main()).toHaveValue('host.mp4')
  })

  it('turns off below two cameras and keeps the other choices', async () => {
    const { user } = setup({}, { angles: [two.angles[1], two.angles[0]] })
    await user.click(tick('host.mp4'))
    expect(state.settings.angles).toEqual([])
    expect(tick('guest.mp4')).toBeChecked()
    expect(screen.queryByRole('combobox', { name: 'Main camera' })).toBeNull()
    await user.click(tick('host.mp4'))
    expect(state.settings.angles).toEqual([{ file: 'guest.mp4', speaker: 'Speaker 2' }, { file: 'host.mp4', speaker: 'Speaker 1' }])
  })

  it('changes which camera is the main one', async () => {
    const { user } = setup({}, { angles: two.angles.map((a) => ({ ...a, speaker: null })) })
    await user.selectOptions(main(), 'guest.mp4')
    expect(state.settings.angles.map((a) => a.file)).toEqual(['guest.mp4', 'host.mp4'])
    expect(panel()).not.toHaveTextContent('Cleared')
  })

  const withGuest = { ...transcripts, 'guest.mp4': transcript('guest.mp4', 'Speaker 1', 'Speaker 2', 'Bo') }

  it('clears automatic names when another camera becomes the main one, and says so', async () => {
    const { user } = setup({ transcripts: withGuest }, two)
    await user.selectOptions(main(), 'guest.mp4')
    expect(state.settings.angles).toEqual([{ file: 'guest.mp4', speaker: null }, { file: 'host.mp4', speaker: null }])
    expect(panel()).toHaveTextContent(
      "Cleared who is on guest.mp4 (Speaker 2) and host.mp4 (Speaker 1): those names were from host.mp4's script.")
  })

  it('keeps a typed name the new main clip has, and clears one it lacks', async () => {
    const angles = [{ file: 'host.mp4', speaker: 'Bo' }, { file: 'guest.mp4', speaker: 'Ana' }]
    const { user } = setup({ transcripts: withGuest }, { angles })
    await user.selectOptions(main(), 'guest.mp4')
    expect(state.settings.angles).toEqual([{ file: 'guest.mp4', speaker: null }, { file: 'host.mp4', speaker: 'Bo' }])
    expect(panel()).toHaveTextContent('Cleared who is on guest.mp4 (Ana)')
  })

  it('keeps typed names while the new main clip is not transcribed', async () => {
    const angles = [{ file: 'host.mp4', speaker: 'Speaker 1' }, { file: 'guest.mp4', speaker: 'Ana' }]
    const { user } = setup({}, { angles })
    await user.selectOptions(main(), 'guest.mp4')
    expect(state.settings.angles).toEqual([{ file: 'guest.mp4', speaker: 'Ana' }, { file: 'host.mp4', speaker: null }])
  })

  it('brings the names back when the main camera is changed back', async () => {
    const { user } = setup({ transcripts: withGuest }, two)
    await user.selectOptions(main(), 'guest.mp4')
    await user.selectOptions(who('guest.mp4'), 'Bo')
    await user.selectOptions(main(), 'host.mp4')
    expect(state.settings.angles).toEqual(two.angles)
    expect(panel()).not.toHaveTextContent('Cleared')
    await user.selectOptions(main(), 'guest.mp4')
    expect(state.settings.angles[0]).toEqual({ file: 'guest.mp4', speaker: 'Bo' })
  })

  it('clears them too when unticking the main camera makes another one the main one', async () => {
    const angles = [...two.angles, { file: 'wide.mp4', speaker: null }]
    const { user } = setup({ transcripts: withGuest }, { angles })
    await user.click(tick('host.mp4'))
    expect(state.settings.angles).toEqual([{ file: 'guest.mp4', speaker: null }, { file: 'wide.mp4', speaker: null }])
    expect(panel()).toHaveTextContent('Cleared who is on guest.mp4 (Speaker 2)')
  })

  it('offers the speakers of the main clip for each camera', async () => {
    const { user } = setup({}, two)
    expect([...who('guest.mp4').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Nobody chosen', 'Speaker 1', 'Speaker 2'])
    await user.selectOptions(who('guest.mp4'), '')
    expect(state.settings.angles[1]).toEqual({ file: 'guest.mp4', speaker: null })
    await user.selectOptions(who('guest.mp4'), 'Speaker 1')
    expect(panel()).toHaveTextContent('Two cameras show Speaker 1')
  })

  it('says when a camera\'s speaker is not in the transcript', () => {
    setup({}, { angles: [two.angles[0], { file: 'guest.mp4', speaker: 'Bo' }] })
    expect(who('guest.mp4')).toHaveValue('Bo')
    expect(panel()).toHaveTextContent('No word in host.mp4 is by Bo.')
  })

  it('says when the speakers are not known yet', () => {
    setup({ transcripts: {} }, two)
    expect(who('host.mp4')).toHaveValue('Speaker 1')
    expect(panel()).toHaveTextContent('once host.mp4 is transcribed')
    expect(panel()).not.toHaveTextContent('No word in')
  })

  it('sets the layout, and says which cameras split and corner use', async () => {
    const { user } = setup({}, two)
    await user.selectOptions(layout(), 'corner')
    expect(state.settings.angleLayout).toBe('corner')
    expect(panel()).toHaveTextContent('Split and corner use the first two cameras: host.mp4 and guest.mp4.')
  })

  it('says when the main camera is not the one the edit is cut from', () => {
    setup({}, { angles: [two.angles[1], two.angles[0]] })
    expect(panel()).toHaveTextContent('The edit has nothing from guest.mp4, the main camera.')
    expect(panel()).toHaveTextContent('host.mp4 is in the edit too: those parts are shown as footage of their own.')
  })

  it('takes four cameras at most', () => {
    const angles = ['host.mp4', 'guest.mp4', 'wide.mp4', 'top.mp4'].map((file) => ({ file, speaker: null }))
    setup({ clips: [...CLIPS, 'top.mp4', 'fifth.mp4'] }, { angles })
    expect(tick('fifth.mp4')).toBeDisabled()
    expect(tick('top.mp4')).toBeEnabled()
    expect(panel()).toHaveTextContent('Four cameras at most.')
  })

  it('lists a chosen camera that is not in the folder, so it can be unticked', async () => {
    const { user } = setup({ clips: ['host.mp4'] }, two)
    expect(panel()).toHaveTextContent('guest.mp4 (missing)')
    await user.click(tick('guest.mp4 (missing)'))
    expect(state.settings.angles).toEqual([])
  })

  it('takes no changes while the settings file can not be read', () => {
    setup({ settingsError: 'reel.settings.json is not valid JSON' })
    expect(tick('host.mp4')).toBeDisabled()
  })

  it('follows the settings file when it changes on disk', () => {
    setup()
    send({ ...DEFAULT_SETTINGS, ...two })
    expect(tick('guest.mp4')).toBeChecked()
    send(DEFAULT_SETTINGS)
    expect(tick('guest.mp4')).not.toBeChecked()
  })
})
