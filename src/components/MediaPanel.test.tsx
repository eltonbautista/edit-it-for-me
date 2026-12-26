import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { MediaPanel } from './MediaPanel'

const store = () => new MemoryStore({ name: 'trip', files: { 'a.mp4': 'v', 'b.mp4': 'v' } })
const state = loadedState(null, { clips: ['a.mp4', 'b.mp4'], durations: { 'a.mp4': 65 } })

describe('MediaPanel', () => {
  it('shows a tile per clip, with its length when known', () => {
    renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, state, store())
    expect(screen.getByRole('button', { name: /a\.mp4/ })).toHaveTextContent('1:05')
    expect(screen.getByRole('button', { name: /b\.mp4/ })).toBeInTheDocument()
  })

  it('says when the folder has no clips', () => {
    renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, loadedState(null), store())
    expect(screen.getByText('No video clips in this folder')).toBeInTheDocument()
  })

  it('picks a clip for the preview when clicked', async () => {
    const onSelect = vi.fn()
    renderWithProject(<MediaPanel selected={null} onSelect={onSelect} />, state, store())
    await userEvent.click(screen.getByRole('button', { name: /b\.mp4/ }))
    expect(onSelect).toHaveBeenCalledWith('b.mp4')
  })

  it('reads a missing length from the video once its metadata loads', async () => {
    const { container, dispatch } = renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, state, store())
    await waitFor(() => expect(container.querySelectorAll('video')).toHaveLength(2))
    const second = container.querySelectorAll('video')[1]
    Object.defineProperty(second, 'duration', { value: 30, configurable: true })
    fireEvent.loadedMetadata(second)
    expect(dispatch).toHaveBeenCalledWith({ type: 'durationFound', file: 'b.mp4', duration: 30 })
  })

  it('finds the length of a browser recording, whose video says Infinity at first', async () => {
    const { container, dispatch } = renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, state, store())
    await waitFor(() => expect(container.querySelectorAll('video')).toHaveLength(2))
    const second = container.querySelectorAll('video')[1]
    Object.defineProperty(second, 'duration', { value: Infinity, configurable: true })
    fireEvent.loadedMetadata(second)
    expect(dispatch).not.toHaveBeenCalled()
    Object.defineProperty(second, 'duration', { value: 7, configurable: true })
    fireEvent.durationChange(second)
    expect(dispatch).toHaveBeenCalledWith({ type: 'durationFound', file: 'b.mp4', duration: 7 })
  })

  it('does not overwrite a length the summary already gave', async () => {
    const { container, dispatch } = renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, state, store())
    await waitFor(() => expect(container.querySelectorAll('video')).toHaveLength(2))
    const first = container.querySelectorAll('video')[0]
    Object.defineProperty(first, 'duration', { value: 99, configurable: true })
    fireEvent.loadedMetadata(first)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('marks a clip the browser cannot decode', async () => {
    const { container, dispatch } = renderWithProject(<MediaPanel selected={null} onSelect={() => {}} />, state, store())
    await waitFor(() => expect(container.querySelectorAll('video')).toHaveLength(2))
    fireEvent.error(container.querySelectorAll('video')[0])
    expect(dispatch).toHaveBeenCalledWith({ type: 'previewFailed', file: 'a.mp4' })
  })
})
