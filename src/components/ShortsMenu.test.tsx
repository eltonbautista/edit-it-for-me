import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Transcript } from '../core/types'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { Shell } from './Shell'

const words = ['one', 'two', 'three', 'four'].map((text, i) => ({ start: i, end: i + 0.8, text, speaker: null }))
const transcript: Transcript = { version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [], words }
const state = {
  ...loadedState('a.mp4 0 5\n', { clips: ['a.mp4'], durations: { 'a.mp4': 5 } }),
  transcripts: { 'a.mp4': transcript },
}
const withShort = { ...state, shorts: ['teaser'] }
const newStore = (files: Record<string, string> = {}) => new MemoryStore({ name: 'trip', files: { 'a.mp4': 'video', ...files } })

const version = () => screen.queryByRole('combobox', { name: 'Version' })
const select = async (user: ReturnType<typeof userEvent.setup>, from: string, to: string) => {
  await user.pointer([{ keys: '[MouseLeft>]', target: screen.getByText(from) }, { target: screen.getByText(to) }, { keys: '[/MouseLeft]' }])
}

describe('the version menu', () => {
  it('is not there until there is a short', () => {
    renderWithProject(<Shell />, state)
    expect(version()).not.toBeInTheDocument()
  })

  it('shows which version is open, with its length and files, and opens another', async () => {
    const user = userEvent.setup()
    const { api } = renderWithProject(<Shell />, withShort)
    expect(version()).toHaveDisplayValue('Main video')
    expect(screen.getByRole('banner')).toHaveTextContent('0:05 · reel.mp4 · exports/reel.srt, .vtt, .txt')
    await user.selectOptions(version()!, 'teaser')
    expect(api.openVersion).toHaveBeenCalledWith('teaser')
  })

  it('shows a short\'s own files, and leaves the reference to the main video', async () => {
    const user = userEvent.setup()
    const { api } = renderWithProject(<Shell />, { ...withShort, version: 'teaser' })
    expect(version()).toHaveDisplayValue('Short: teaser')
    expect(screen.getByRole('banner')).toHaveTextContent('shorts/teaser.mp4 · exports/teaser.srt')
    expect(screen.queryByRole('textbox', { name: 'Reference link or file name' })).not.toBeInTheDocument()
    await user.selectOptions(version()!, 'Main video')
    expect(api.openVersion).toHaveBeenCalledWith(null)
  })

  it('names a short\'s cut list when that changed on disk', () => {
    renderWithProject(<Shell />, { ...withShort, version: 'teaser', conflict: { diskText: '', diskModified: 2 } })
    expect(screen.getByRole('alert')).toHaveTextContent('shorts/teaser.txt changed on disk')
  })

})

describe('Make a short', () => {
  const button = () => screen.getByRole('button', { name: 'Make a short' })
  const name = () => screen.getByRole('textbox', { name: 'Name' })

  it('needs words selected', async () => {
    const user = userEvent.setup()
    renderWithProject(<Shell />, state, newStore())
    expect(button()).toBeDisabled()
    await select(user, 'two', 'three')
    expect(button()).toBeEnabled()
  })

  it('writes the selected words and tall, captioned options, then opens it, all by keyboard', async () => {
    const user = userEvent.setup()
    const store = newStore()
    const settings = { ...DEFAULT_SETTINGS, aspect: '16:9' as const, maxLength: 30, studioSound: true }
    const { api, dispatch } = renderWithProject(<Shell />, { ...state, settings }, store)
    await select(user, 'two', 'three')
    button().focus()
    await user.keyboard('{Enter}')
    expect(name()).toHaveFocus()
    await user.keyboard('teaser{Enter}')
    await waitFor(() => expect(api.openVersion).toHaveBeenCalledWith('teaser'))
    const made = store.forShort('teaser')
    expect((await made.readCuts())?.text).toBe('a.mp4 0:00.90 0:02.90\n')
    expect(await made.readSettings()).toMatchObject({ aspect: '9:16', captions: true, maxLength: null, studioSound: true })
    expect(dispatch).toHaveBeenCalledWith({ type: 'refreshed', shorts: ['teaser'] })
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument()
  })

  it.each([['reel', /main video/], ['a/b', /only letters/], ['Teaser', /already/]])('says why "%s" won\'t do, and writes nothing', async (typed, why) => {
    const user = userEvent.setup()
    const store = newStore({ 'shorts/teaser.txt': 'a.mp4 0 1\n' })
    const { api } = renderWithProject(<Shell />, withShort, store)
    await select(user, 'two', 'three')
    await user.click(button())
    await user.type(name(), `${typed}{Enter}`)
    expect(await screen.findByRole('alert')).toHaveTextContent(why)
    expect(name()).toHaveAttribute('aria-invalid', 'true')
    expect(name()).toHaveAccessibleDescription(why)
    expect(api.openVersion).not.toHaveBeenCalled()
    expect((await store.forShort('teaser').readCuts())?.text).toBe('a.mp4 0 1\n')
  })

  it('closes on Escape and gives the focus back', async () => {
    const user = userEvent.setup()
    renderWithProject(<Shell />, state, newStore())
    await select(user, 'two', 'three')
    await user.click(button())
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument()
    expect(button()).toHaveFocus()
  })
})

describe('a title when there are shorts', () => {
  const note = /belongs to the footage: it shows in every version that has these words/

  it('is said to belong to the footage', async () => {
    const user = userEvent.setup()
    renderWithProject(<Shell />, withShort)
    await select(user, 'two', 'three')
    await user.click(screen.getByRole('button', { name: 'Add title' }))
    expect(screen.getByRole('form', { name: 'Add title' })).toHaveTextContent(note)
  })

  it('has nothing of the kind to say without them', async () => {
    const user = userEvent.setup()
    renderWithProject(<Shell />, state)
    await select(user, 'two', 'three')
    await user.click(screen.getByRole('button', { name: 'Add title' }))
    expect(screen.queryByText(note)).not.toBeInTheDocument()
  })

  it('on footage a short does not play is not listed there, where removing it would take it from the others', () => {
    const layer = { id: '1', file: 'a.mp4', start: 4, end: 4.5, kind: 'title' as const, text: 'Elsewhere', subtitle: null, style: 'headline' as const }
    const trimmed = { ...loadedState('a.mp4 0 2\n', { clips: ['a.mp4'] }), transcripts: { 'a.mp4': transcript }, layers: [layer] }
    const main = renderWithProject(<Shell />, trimmed)
    expect(screen.getByRole('list', { name: 'Not in the script' })).toHaveTextContent('Elsewhere')
    main.unmount()
    renderWithProject(<Shell />, { ...trimmed, version: 'teaser', shorts: ['teaser'] })
    expect(screen.queryByRole('list', { name: 'Not in the script' })).not.toBeInTheDocument()
  })
})
