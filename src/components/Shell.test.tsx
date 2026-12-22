import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Transcript } from '../core/types'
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
