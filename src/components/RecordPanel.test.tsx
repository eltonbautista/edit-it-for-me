import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProjectState } from '../state/projectReducer'
import { MemoryStore } from '../store/MemoryStore'
import { FakeRecorder, fakeMedia } from '../test/fakeMedia'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { switchBlockers } from '../hooks/beforeSwitch'
import { RecordPanel } from './RecordPanel'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 22, 14, 3, 30))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  switchBlockers.clear()
})

const CAMERA = 'camera 2026-12-22 14.03.mp4'
const SCREEN = 'screen 2026-12-22 14.03.mp4'

async function setup(overrides: Partial<ProjectState> = {}) {
  const media = fakeMedia()
  const store = new MemoryStore({ name: 'trip', files: {} })
  const view = renderWithProject(<RecordPanel />, loadedState('a.mp4 0 1\n', overrides), store)
  const user = userEvent.setup()
  const click = (name: string | RegExp) => user.click(screen.getByRole('button', { name }))
  const open = () => click('Record…')
  const record = async (source?: string) => {
    await open()
    if (source) await user.click(screen.getByRole('radio', { name: source }))
    await click('Start recording')
    await screen.findByRole('button', { name: 'Stop recording' })
    act(() => FakeRecorder.made.forEach((each) => each.give('data ')))
    await click('Stop recording')
  }
  const live = () => media.tracks.filter((track) => track.readyState === 'live')
  const actions = () => view.dispatch.mock.calls.map(([action]) => action)
  return { ...view, media, store, user, click, open, record, live, actions }
}

const added = (file: string) => ({ type: 'edit', edit: { op: 'add', cut: { id: expect.any(String), file, start: 0, end: null } } })

describe('RecordPanel', () => {
  it('asks for nothing until it is opened, shows the camera muted, and lets it go when closed', async () => {
    const { media, open, click, live, container } = await setup()
    expect(media.getUserMedia).not.toHaveBeenCalled()
    await open()
    await waitFor(() => expect(container.querySelector('video')).not.toBeNull())
    expect(container.querySelector('video')!.muted).toBe(true)
    await click('Close')
    expect(live()).toEqual([])
    expect(container.querySelector('video')).toBeNull()
  })

  it('keeps the keyboard focus in the panel as its buttons come and go', async () => {
    const { user } = await setup()
    screen.getByRole('button', { name: 'Record…' }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('radio', { name: 'Camera' })).toHaveFocus()
    screen.getByRole('button', { name: 'Start recording' }).focus()
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: 'Stop recording' })
    expect(screen.getByRole('button', { name: 'Stop recording' })).toHaveFocus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start recording' })).toHaveFocus())
    screen.getByRole('button', { name: 'Close' }).focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('button', { name: 'Record…' })).toHaveFocus()
  })

  it('adds what was recorded to the end of the edit and lists it', async () => {
    const { record, actions } = await setup()
    await record()
    await waitFor(() => expect(actions()).toContainEqual(added(CAMERA)))
    expect(actions()).toContainEqual({ type: 'refreshed', clips: [CAMERA], media: [CAMERA] })
    expect(await screen.findByRole('status')).toHaveTextContent(`Saved ${CAMERA} and added it to the end of the edit.`)
  })

  it('cuts only the screen, and sets the two as cameras with the camera in a corner', async () => {
    const { record, actions } = await setup()
    await record('Camera and screen')
    await waitFor(() => expect(actions()).toContainEqual(added(SCREEN)))
    expect(actions()).not.toContainEqual(added(CAMERA))
    expect(actions()).toContainEqual({
      type: 'setSettings',
      settings: expect.objectContaining({
        angles: [{ file: SCREEN, speaker: null }, { file: CAMERA, speaker: null }],
        angleLayout: 'corner',
      }),
    })
    expect(screen.getByRole('status')).toHaveTextContent('camera in a corner')
  })

  it('leaves cameras that are already set as they are, and says so', async () => {
    const before = loadedState(null).settings
    const angles = [{ file: 'a.mp4', speaker: null }, { file: 'b.mp4', speaker: null }]
    const { record, actions, open } = await setup({ settings: { ...before, angles } })
    await open()
    expect(screen.queryByText(/cameras set/i)).toBeNull()
    await userEvent.click(screen.getByRole('radio', { name: 'Camera and screen' }))
    expect(screen.getByText(/already has cameras set/i)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    await record()
    await waitFor(() => expect(actions()).toContainEqual(added(SCREEN)))
    expect(actions().filter((action) => action.type === 'setSettings')).toEqual([])
  })

  it('says it goes to the short that is open', async () => {
    const { record } = await setup({ version: 'teaser' })
    await record()
    expect(await screen.findByRole('status')).toHaveTextContent('added it to the end of the short "teaser"')
  })

  it('keeps the file out of an edit that cannot be written, and says so', async () => {
    const { record, actions, store } = await setup({ readOnly: true })
    await record()
    expect(await screen.findByRole('status')).toHaveTextContent(/not added to the edit/)
    expect(await store.listClips()).toEqual([CAMERA])
    expect(actions().filter((action) => action.type === 'edit')).toEqual([])
  })

  it('warns that a reel that fills a narrower frame cuts the sides off a screen', async () => {
    const before = loadedState(null).settings
    const { open, user } = await setup()
    await open()
    expect(screen.queryByText(/sides of a screen are cut off/)).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Screen' }))
    expect(screen.getByText(/sides of a screen are cut off/)).toBeInTheDocument()
    expect(before).toMatchObject({ aspect: '9:16', fit: 'crop' })
  })

  it.each([{ fit: 'blur' as const }, { aspect: '16:9' as const }])('has no such warning with %o', async (change) => {
    const { open, user } = await setup({ settings: { ...loadedState(null).settings, ...change } })
    await open()
    await user.click(screen.getByRole('radio', { name: 'Screen' }))
    expect(screen.queryByText(/sides of a screen are cut off/)).toBeNull()
  })

  it('explains a refused permission', async () => {
    const { media, open } = await setup()
    media.getUserMedia.mockRejectedValue(new DOMException('no', 'NotAllowedError'))
    await open()
    expect(await screen.findByRole('alert')).toHaveTextContent(/not allowed/)
  })

  it('cannot be closed or changed while recording, and says what a closed tab would lose', async () => {
    const { open, click } = await setup()
    await open()
    expect(screen.getByText(/tab closes or crashes first, the recording is lost/i)).toBeInTheDocument()
    await click('Start recording')
    await screen.findByRole('button', { name: 'Stop recording' })
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: 'Screen' })).toBeDisabled()
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
  })
})
