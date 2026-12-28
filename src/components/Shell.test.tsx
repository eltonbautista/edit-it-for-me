import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as cleanup from '../core/cleanup'
import type { Transcript } from '../core/types'
import { ProjectContext } from '../state/useProject'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { Shell } from './Shell'

vi.mock('../core/cleanup', { spy: true })

const transcript: Transcript = {
  version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [], words: [{ start: 0, end: 1, text: 'hello', speaker: null }],
}
const plain = loadedState('a.mp4 0 5\n', { clips: ['a.mp4'] })
const transcribed = { ...plain, transcripts: { 'a.mp4': transcript } }

const tab = (name: string) => screen.getByRole('tab', { name })
const open = (name: string) => expect(tab(name)).toHaveAttribute('aria-selected', 'true')

describe('Shell tabs', () => {
  it('shows the storyboard first when no clip has a transcript', () => {
    renderWithProject(<Shell />, plain)
    open('Storyboard')
    expect(screen.getByRole('heading', { name: 'Storyboard' })).toBeInTheDocument()
  })

  it('shows the script first when a clip has a transcript', () => {
    renderWithProject(<Shell />, transcribed)
    open('Script')
    expect(screen.getByRole('application', { name: 'Script' })).toHaveTextContent('hello')
    expect(screen.queryByRole('heading', { name: 'Storyboard' })).not.toBeInTheDocument()
  })

  it('switches by click and by arrow keys', async () => {
    renderWithProject(<Shell />, transcribed)
    await userEvent.click(tab('Storyboard'))
    open('Storyboard')
    expect(screen.getByRole('heading', { name: 'Storyboard' })).toBeInTheDocument()
    await userEvent.keyboard('{ArrowLeft}')
    open('Script')
    expect(tab('Script')).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    open('Storyboard')
  })
})

describe('Shell player', () => {
  const words = [{ start: 1, end: 1.4, text: 'hello', speaker: null }, { start: 3, end: 3.4, text: 'there', speaker: null }]
  const state = { ...loadedState('a.mp4 0.5 5\n', { clips: ['a.mp4'] }), transcripts: { 'a.mp4': { ...transcript, words } } }

  it('seeks to a clicked word, coming back to the edit preview from a source clip', async () => {
    const { container } = renderWithProject(<Shell />, state, new MemoryStore({ name: 'trip', files: { 'a.mp4': 'video' } }))
    await userEvent.click(screen.getByRole('button', { name: 'a.mp4' }))
    expect(screen.getByRole('button', { name: 'Source clip' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByText('there'))
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true')
    const video = () => container.querySelector<HTMLVideoElement>('.prev__frame video')!
    await waitFor(() => expect(video().currentTime).toBe(3))
    expect(screen.getByText('there')).toHaveAttribute('aria-current', 'true')
  })
})

describe('Shell: a title that is being written', () => {
  const words = ['one', 'two'].map((text, i) => ({ start: i, end: i + 0.8, text, speaker: null }))
  const state = { ...loadedState('a.mp4 0 5\n', { clips: ['a.mp4'] }), transcripts: { 'a.mp4': { ...transcript, words } } }
  const field = () => screen.getByRole('textbox', { name: 'Title' })
  /** Whether closing the tab now would ask first. */
  const asks = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  async function typing() {
    const user = userEvent.setup()
    const view = renderWithProject(<Shell />, state)
    await user.pointer([{ keys: '[MouseLeft>]', target: screen.getByText('one') }, { target: screen.getByText('two') }, { keys: '[/MouseLeft]' }])
    await user.click(screen.getByRole('button', { name: 'Add title' }))
    await user.type(field(), 'Maria')
    return { user, ...view }
  }

  it('is still there after a look at the storyboard, unsaved, and closing the browser tab asks meanwhile', async () => {
    const { user, dispatch } = await typing()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Style' }), 'headline')
    await user.click(tab('Storyboard'))
    expect(asks()).toBe(true)
    await user.click(tab('Script'))
    expect(field()).toHaveValue('Maria')
    expect(screen.getByRole('combobox', { name: 'Style' })).toHaveValue('headline')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setLayers' }))
  })

  it('leaves the keyboard on the tabs when the script comes back', async () => {
    const { user } = await typing()
    await user.click(tab('Storyboard'))
    await user.keyboard('{ArrowLeft}')
    expect(field()).toHaveValue('Maria')
    expect(tab('Script')).toHaveFocus()
  })

  it('stays gone once cancelled', async () => {
    const { user, dispatch } = await typing()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(tab('Storyboard'))
    expect(asks()).toBe(false)
    await user.click(tab('Script'))
    expect(screen.queryByRole('form')).toBeNull()
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'setLayers' }))
  })
})

describe('Shell: B-roll that is being chosen', () => {
  it('is still there after a look at the storyboard', async () => {
    const words = ['one', 'two'].map((text, i) => ({ start: i, end: i + 0.8, text, speaker: null }))
    const state = { ...loadedState('a.mp4 0 5\n', { clips: ['a.mp4'] }), media: ['b.mp4'], transcripts: { 'a.mp4': { ...transcript, words } } }
    const user = userEvent.setup()
    renderWithProject(<Shell />, state)
    await user.pointer([{ keys: '[MouseLeft>]', target: screen.getByText('one') }, { target: screen.getByText('two') }, { keys: '[/MouseLeft]' }])
    await user.click(screen.getByRole('button', { name: 'Add B-roll' }))
    await user.selectOptions(screen.getByRole('listbox', { name: 'File' }), 'b.mp4')
    await user.click(tab('Storyboard'))
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    await user.click(tab('Script'))
    expect(screen.getByRole('listbox', { name: 'File' })).toHaveValue('b.mp4')
  })
})

describe('Shell: the groups of the side column', () => {
  const groupOf = (element: HTMLElement) => element.closest('details')
  const summary = (name: string) => screen.getByText(name, { selector: 'summary' })

  it('folds the options away by subject, with only the render commands open', () => {
    renderWithProject(<Shell />, transcribed)
    expect([...document.querySelectorAll('.aside summary')].map((s) => s.textContent))
      .toEqual(['Clean-up', 'Look', 'Cameras', 'Sound', 'Export'])
    expect(groupOf(screen.getByRole('checkbox', { name: 'Remove pauses' }))).toContainElement(summary('Clean-up'))
    expect(groupOf(screen.getByRole('combobox', { name: 'Shape' }))).toContainElement(summary('Look'))
    expect(groupOf(screen.getByRole('textbox', { name: 'Music file' }))).toContainElement(summary('Sound'))
    expect(groupOf(screen.getByRole('combobox', { name: 'Size' }))).toContainElement(summary('Export'))
    expect([...document.querySelectorAll<HTMLDetailsElement>('.aside details')].filter((d) => d.open))
      .toEqual([groupOf(summary('Export'))])
  })

  it('leaves the preview, the clips, recording and the plan outside them', () => {
    renderWithProject(<Shell />, plain)
    for (const element of [screen.getByRole('button', { name: 'Edit' }), screen.getByRole('button', { name: 'a.mp4' }),
      screen.getByRole('button', { name: 'Record…' }), screen.getByRole('textbox', { name: 'Editing plan' })]) {
      expect(groupOf(element)).toBeNull()
    }
  })

  it('keeps what was typed in a group that is closed and opened again', async () => {
    renderWithProject(<Shell />, plain)
    await userEvent.click(summary('Sound'))
    await userEvent.type(screen.getByRole('textbox', { name: 'Language' }), 'english')
    await userEvent.click(summary('Sound'))
    expect(groupOf(summary('Sound'))).not.toHaveAttribute('open')
    await userEvent.click(summary('Sound'))
    expect(screen.getByRole('textbox', { name: 'Language' })).toHaveValue('english')
    expect(screen.getByRole('alert')).toHaveTextContent('Write a short code')
  })

  it('leaves Space on a group title to open it, not to play', () => {
    renderWithProject(<Shell />, plain)
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    summary('Look').dispatchEvent(space)
    expect(space.defaultPrevented).toBe(false)
  })
})

describe('Shell: the Clean-up group', () => {
  const words = ['we', 'um', 'go'].map((text, i) => ({ start: i, end: i + 0.8, text, speaker: null }))
  const state = { ...loadedState('a.mp4 0 3\n', { clips: ['a.mp4'] }), transcripts: { 'a.mp4': { ...transcript, words } } }
  const summary = () => screen.getByText('Clean-up', { selector: 'summary' })
  const rows = () => document.querySelectorAll('.clean__row')

  it('works nothing out while closed, and keeps the ticks for the next time it is open', async () => {
    vi.mocked(cleanup.findCleanups).mockClear()
    renderWithProject(<Shell />, state)
    expect(cleanup.findCleanups).not.toHaveBeenCalled()
    expect(rows()).toHaveLength(0)
    await userEvent.click(summary())
    await waitFor(() => expect(rows()).toHaveLength(1))
    await userEvent.click(screen.getByRole('checkbox', { name: /^um/ }))
    await userEvent.click(summary())
    await waitFor(() => expect(rows()).toHaveLength(0))
    await userEvent.click(summary())
    expect(await screen.findByRole('checkbox', { name: /^um/ })).not.toBeChecked()
  })
})

describe('Shell: opening another version or folder', () => {
  const groups = () => Object.fromEntries([...document.querySelectorAll<HTMLDetailsElement>('.aside details')]
    .map((group) => [group.querySelector('summary')!.textContent, group.open]))
  const summary = (name: string) => screen.getByText(name, { selector: 'summary' })

  it('leaves the groups of the side column as they were', async () => {
    const { rerender, api } = renderWithProject(<Shell />, plain)
    await userEvent.click(summary('Sound'))
    await userEvent.click(summary('Export'))
    const was = groups()
    expect(was).toMatchObject({ Sound: true, Export: false, Look: false })
    for (const next of [{ ...plain, version: 'short-1' }, { ...plain, storeName: 'other' }]) {
      rerender(<ProjectContext.Provider value={{ ...api, state: next }}><Shell /></ProjectContext.Provider>)
      expect(groups()).toEqual(was)
    }
  })
})
