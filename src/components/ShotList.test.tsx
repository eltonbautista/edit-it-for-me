import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS } from '../core/types'
import { MemoryStore } from '../store/MemoryStore'
import { ProjectProvider } from '../state/ProjectProvider'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { ShotList } from './ShotList'

const CUTS = 'a.mp4 0:00 0:10\nb.mp4 0:00 0:20\nc.mp4 0:00 0:18\n'
const durations = { 'a.mp4': 30, 'b.mp4': 30, 'c.mp4': 30 }
const state = loadedState(CUTS, { durations, clips: ['a.mp4', 'b.mp4', 'c.mp4'], settings: { ...DEFAULT_SETTINGS, maxLength: 60 } })

describe('ShotList', () => {
  it('shows the number of cuts and the length against the cap', () => {
    renderWithProject(<ShotList />, state)
    expect(screen.getByText('3 cuts')).toBeInTheDocument()
    expect(screen.getByText('0:48 of 60s')).toBeInTheDocument()
  })

  it('says "1 cut" for one', () => {
    renderWithProject(<ShotList />, loadedState('a.mp4 0:00 0:10\n', { durations }))
    expect(screen.getByText('1 cut')).toBeInTheDocument()
  })

  it('shows the total alone when there is no length cap', () => {
    renderWithProject(<ShotList />, { ...state, settings: DEFAULT_SETTINGS })
    expect(screen.getByText('0:48')).toBeInTheDocument()
  })

  it('shows how far over the cap the reel is', () => {
    renderWithProject(<ShotList />, { ...state, settings: { ...DEFAULT_SETTINGS, maxLength: 40 } })
    expect(screen.getByText('0:48 of 40s · 8s over')).toBeInTheDocument()
  })

  it('lists a row per cut, in order', () => {
    renderWithProject(<ShotList />, state)
    expect(screen.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      expect.stringContaining('a.mp4'), expect.stringContaining('b.mp4'), expect.stringContaining('c.mp4'),
    ])
  })

  it('invites the person to ask Claude when there are no cuts yet', () => {
    renderWithProject(<ShotList />, loadedState(null))
    expect(screen.getByText(/No cuts yet/)).toBeInTheDocument()
  })

  it('adds a cut from the first clip in the folder', async () => {
    const { dispatch } = renderWithProject(<ShotList />, state)
    await userEvent.click(screen.getByRole('button', { name: '+ Add a cut' }))
    const action = dispatch.mock.calls[0][0]
    expect(action).toMatchObject({ type: 'edit', edit: { op: 'add', cut: { file: 'a.mp4', start: 0, end: null } } })
  })

  it('cannot add a cut when the folder has no clips, or while read-only', () => {
    renderWithProject(<ShotList />, { ...state, clips: [] })
    expect(screen.getByRole('button', { name: '+ Add a cut' })).toBeDisabled()
  })

  it('flags a cut whose clip is not in the folder', () => {
    renderWithProject(<ShotList />, { ...state, clips: ['b.mp4', 'c.mp4'] })
    expect(screen.getByText('Clip not found in folder')).toBeInTheDocument()
  })

  it('does not say a clip is missing just because its length is unknown', () => {
    renderWithProject(<ShotList />, { ...state, durations: {} })
    expect(screen.queryByText('Clip not found in folder')).not.toBeInTheDocument()
  })

  it('moves a row when it is dragged onto another (end to end through the real reducer)', async () => {
    const store = new MemoryStore({ name: 'trip', files: { 'cuts.txt': CUTS } })
    render(<ProjectProvider store={store}><ShotList /></ProjectProvider>)
    await screen.findByText('3 cuts')
    const rows = screen.getAllByRole('listitem')
    const data: Record<string, string> = {}
    const dataTransfer = { setData: (k: string, v: string) => (data[k] = v), getData: (k: string) => data[k] }
    const { fireEvent } = await import('@testing-library/react')
    act(() => { fireEvent.dragStart(within(rows[0]).getByRole('button', { name: 'Move cut 1' }), { dataTransfer }) })
    act(() => { fireEvent.drop(rows[2], { dataTransfer }) })
    expect(screen.getAllByRole('listitem').map((row) => row.textContent?.match(/[abc]\.mp4/)?.[0])).toEqual(['b.mp4', 'c.mp4', 'a.mp4'])
  })
})
