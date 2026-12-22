import { useState } from 'react'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { PhonePreview } from './PhonePreview'
import type { PreviewView } from './PhonePreview'
import type { CutPlayerApi } from '../hooks/useCutPlayer'

const store = () => new MemoryStore({ name: 'trip', files: { 'a.mp4': 'video', 'b.mp4': 'video' } })
const video = (container: HTMLElement) => container.querySelector('video') as HTMLVideoElement
const playhead = (el: HTMLVideoElement, seconds: number) =>
  Object.defineProperty(el, 'currentTime', { value: seconds, configurable: true, writable: true })

const player: CutPlayerApi = { videoRef: () => {}, playing: false, skipped: [], toggle: () => {}, seek: () => {}, playAround: () => {}, playTake: () => {}, onTick: () => () => {} }

/** The preview with the tab held here, as the Shell holds it. */
function Preview({ clip, start = clip ? 'source' : 'render' }: { clip: string | null; start?: PreviewView }) {
  const [view, setView] = useState<PreviewView>(start)
  return <PhonePreview clip={clip} view={view} onView={setView} player={player} />
}

describe('PhonePreview', () => {
  it('says what to do when there is nothing to play', () => {
    renderWithProject(<Preview clip={null} />, loadedState(null), store())
    expect(screen.getByText(/Nothing to play yet. Add a cut, or start the render command/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Render' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Source clip' })).toBeDisabled()
  })

  it('opens on the edit', () => {
    renderWithProject(<Preview clip={null} start="edit" />, loadedState('a.mp4 1 2\n', { renderUrl: 'blob:render' }), store())
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Play' })).toBeInTheDocument()
  })

  it('plays the render when there is one', () => {
    const { container } = renderWithProject(<Preview clip={null} />, loadedState(null, { renderUrl: 'blob:render' }), store())
    expect(video(container)).toHaveAttribute('src', 'blob:render')
  })

  it('plays the chosen source clip when there is no render', async () => {
    const { container } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toHaveAttribute('src', expect.stringMatching(/^blob:/)))
  })

  it('lets the person switch between the render and the source clip when both exist', async () => {
    const { container } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null, { renderUrl: 'blob:render' }), store())
    await waitFor(() => expect(video(container)).toHaveAttribute('src', expect.stringMatching(/^blob:test/)))
    await userEvent.click(screen.getByRole('button', { name: 'Render' }))
    expect(video(container)).toHaveAttribute('src', 'blob:render')
    expect(screen.queryByRole('button', { name: 'Set In' })).not.toBeInTheDocument()
  })

  it('adds a cut from the playhead with Set In, Set Out and Add cut', async () => {
    const { container, dispatch } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toBeInTheDocument())
    const el = video(container)
    playhead(el, 3.2)
    await userEvent.click(screen.getByRole('button', { name: 'Set In' }))
    playhead(el, 8.75)
    await userEvent.click(screen.getByRole('button', { name: 'Set Out' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add cut' }))
    expect(dispatch).toHaveBeenCalledWith({
      type: 'edit',
      edit: { op: 'add', cut: { id: expect.any(String), file: 'a.mp4', start: 3.2, end: 8.75 } },
    })
  })

  it('adds an open-ended cut from the start when only In is set', async () => {
    const { container, dispatch } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toBeInTheDocument())
    playhead(video(container), 2)
    await userEvent.click(screen.getByRole('button', { name: 'Set In' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add cut' }))
    expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'add', cut: expect.objectContaining({ start: 2, end: null }) } })
  })

  it('will not add a cut whose Out is not after its In', async () => {
    const { container } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toBeInTheDocument())
    playhead(video(container), 5)
    await userEvent.click(screen.getByRole('button', { name: 'Set In' }))
    playhead(video(container), 4)
    await userEvent.click(screen.getByRole('button', { name: 'Set Out' }))
    expect(screen.getByRole('button', { name: 'Add cut' })).toBeDisabled()
  })

  it('learns the clip length from the video when the summary did not have it', async () => {
    const { container, dispatch } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toBeInTheDocument())
    Object.defineProperty(video(container), 'duration', { value: 12.5, configurable: true })
    fireEvent.loadedMetadata(video(container))
    expect(dispatch).toHaveBeenCalledWith({ type: 'durationFound', file: 'a.mp4', duration: 12.5 })
  })

  it('reports a clip the browser cannot play', async () => {
    const { container, dispatch } = renderWithProject(<Preview clip="a.mp4" />, loadedState(null), store())
    await waitFor(() => expect(video(container)).toBeInTheDocument())
    fireEvent.error(video(container))
    expect(dispatch).toHaveBeenCalledWith({ type: 'previewFailed', file: 'a.mp4' })
  })
})
