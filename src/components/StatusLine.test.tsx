import { act, screen } from '@testing-library/react'
import type { RenderStatus } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { StatusLine } from './StatusLine'

const NOW = 1_700_000_000_000
const MINUTE = 60_000

beforeEach(() => vi.useFakeTimers({ now: NOW }))
afterEach(() => vi.useRealTimers())

const show = (status: RenderStatus | null) => renderWithProject(<StatusLine />, loadedState(null, { status }))

describe('StatusLine', () => {
  it('shows nothing before the render command has run', () => {
    const { container } = show(null)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows what the render is doing', () => {
    show({ state: 'working', message: 'Rendering 3 cuts...', updated: NOW - 9 * MINUTE })
    expect(screen.getByRole('status')).toHaveTextContent('Rendering 3 cuts...')
  })

  it('shows why a render failed', () => {
    show({ state: 'failed', message: 'The music file is not there', updated: NOW - 60 * MINUTE })
    expect(screen.getByRole('alert')).toHaveTextContent('Render failed: The music file is not there')
  })

  it('says the command may have stopped when "working" is over 10 minutes old', () => {
    show({ state: 'working', message: 'Rendering 3 cuts...', updated: NOW - 11 * MINUTE })
    expect(screen.getByRole('alert')).toHaveTextContent('The render command may have stopped')
  })

  it('notices that while the app stays open', () => {
    show({ state: 'working', message: 'Rendering 3 cuts...', updated: NOW })
    act(() => vi.advanceTimersByTime(11 * MINUTE))
    expect(screen.getByRole('alert')).toHaveTextContent('The render command may have stopped')
  })

  it('never calls a finished render stopped', () => {
    show({ state: 'idle', message: 'Done: reel.mp4', updated: NOW - 60 * MINUTE })
    expect(screen.getByRole('status')).toHaveTextContent('Done: reel.mp4')
  })
})
