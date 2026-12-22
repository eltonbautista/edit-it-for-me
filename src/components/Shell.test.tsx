import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Transcript } from '../core/types'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { Shell } from './Shell'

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
