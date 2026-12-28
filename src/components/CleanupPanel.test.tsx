import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useReducer } from 'react'
import type { Transcript, Word } from '../core/types'
import { projectReducer } from '../state/projectReducer'
import type { ProjectAction, ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { loadedState } from '../test/renderWithProject'
import { CleanupPanel } from './CleanupPanel'

/** Word i is said from i + 0.2 to i + 0.8. */
function transcript(clip: string, texts: string): Transcript {
  const words: Word[] = texts.split(' ').map((text, i) => ({ start: i + 0.2, end: i + 0.8, text, speaker: null }))
  return { version: 1, clip, size: 1, language: 'en', words, peaks: [] }
}

const transcripts = { 'a.mp4': transcript('a.mp4', 'we um go, like, far far now') }
const CUTS = 'a.mp4 0 7\n'

let state: ProjectState
let dispatch: (action: ProjectAction) => void
const onPlay = vi.fn()

function Harness({ initial }: { initial: ProjectState }) {
  const [current, send] = useReducer(projectReducer, initial)
  useEffect(() => {
    state = current
    dispatch = (action) => act(() => send(action))
  })
  const api = { state: current, dispatch: send, store: null, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false } }
  return (
    <ProjectContext.Provider value={api}>
      <CleanupPanel onPlay={onPlay} />
    </ProjectContext.Provider>
  )
}

function setup(overrides: Partial<ProjectState> = {}, cuts = CUTS) {
  const user = userEvent.setup()
  render(<Harness initial={loadedState(cuts, { transcripts, ...overrides })} />)
  return { user }
}

const box = (name: RegExp) => screen.getByRole('checkbox', { name })
const ticked = () => screen.getAllByRole('checkbox').map((el) => (el as HTMLInputElement).checked)
const remove = () => screen.getByRole('button', { name: 'Remove ticked' })
const summary = () => screen.getByText(/ticked, saving/)
const times = () => state.doc.cuts.map((cut) => [cut.start, cut.end])

describe('CleanupPanel', () => {
  it('lists what it found by kind, with counts, ticks and the time saved', () => {
    setup()
    const group = (name: string) => within(screen.getByRole('group', { name }))
    expect(group('Filler words (2)').getAllByRole('checkbox')).toHaveLength(2)
    expect(group('Repeats (1)').getByRole('checkbox', { name: 'far 0:04' })).toBeChecked()
    expect(screen.queryByRole('group', { name: /Long pauses/ })).not.toBeInTheDocument()
    expect(box(/^um 0:01/)).toBeChecked()
    expect(box(/^like 0:03/)).not.toBeChecked()
    expect(summary()).toHaveTextContent('2 of 3 ticked, saving 2.0 s')
  })

  it('removes what is ticked as one undo step', async () => {
    const { user } = setup()
    await user.click(remove())
    expect(times()).toEqual([[0, 1], [2, 4], [5, 7]])
    expect(state.past).toHaveLength(1)
    dispatch({ type: 'undo' })
    expect(times()).toEqual([[0, 7]])
    expect(summary()).toHaveTextContent('2 of 3 ticked')
  })

  it('keeps a tick the person changed while the suggestion is there', async () => {
    const { user } = setup()
    await user.click(box(/^um/))
    await user.click(box(/^like/))
    expect(ticked()).toEqual([false, true, true])
    dispatch({ type: 'edit', edit: { op: 'add', cut: { id: 'n', file: 'a.mp4', start: 0, end: 2 } } })
    expect(ticked()).toEqual([false, true, false, true]) // a copy of the unticked "um" is not ticked either
    await user.click(remove())
    expect(box(/^um 0:01/)).not.toBeChecked() // the one left unticked is still there
  })

  it('leaves the second copy of an unticked word unticked when the first is deleted', async () => {
    const { user } = setup({}, 'a.mp4 0 3\na.mp4 0 3\n')
    await user.click(screen.getByRole('checkbox', { name: 'um 0:04' }))
    dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } })
    expect(box(/^um 0:01/)).not.toBeChecked()
  })

  it('never passes a ticked retake to another copy', async () => {
    const takes = { 'a.mp4': transcript('a.mp4', 'We built the tunnel. We built a tunnel.') }
    const { user } = setup({ transcripts: takes }, 'a.mp4 0 8\na.mp4 0 8\n')
    const retake = () => screen.getAllByRole('checkbox', { name: /^Remove: We built the tunnel/ })
    await user.click(retake()[0])
    dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } })
    expect(retake()[0]).not.toBeChecked()
    dispatch({ type: 'undo' })
    expect(retake()[0]).toBeChecked()
  })

  it('forgets its own ticks when cuts.txt is read again, as ids may then name other footage', async () => {
    const { user } = setup()
    await user.click(box(/^um/))
    await user.click(box(/^like/))
    dispatch({ type: 'externalCuts', text: 'a.mp4 0 6\n', modified: 2 })
    expect(box(/^um/)).not.toBeChecked()
    expect(box(/^like/)).not.toBeChecked()
  })

  it('counts a cut written to run past its clip as ending there', () => {
    setup({ durations: { 'a.mp4': 7 } }, 'a.mp4 0 999\na.mp4 0 7\n')
    expect(screen.getByRole('checkbox', { name: 'um 0:08' })).toBeInTheDocument()
  })

  it('follows a correction', () => {
    setup()
    dispatch({ type: 'setTranscript', transcript: transcript('a.mp4', 'we am go, like, far far now') })
    expect(screen.queryByRole('checkbox', { name: /^um/ })).not.toBeInTheDocument()
  })

  it('plays a suggestion', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Play um at 0:01' }))
    expect(onPlay).toHaveBeenCalledWith(expect.objectContaining({ kind: 'filler', label: 'um', cutIndex: 0, from: 1, to: 2 }))
  })

  it('works by keyboard', async () => {
    const { user } = setup()
    box(/^um/).focus()
    await user.keyboard(' ')
    expect(box(/^um/)).not.toBeChecked()
    await user.tab()
    await user.keyboard('{Enter}')
    expect(onPlay).toHaveBeenCalled()
  })

  it('cannot apply during a conflict or while cuts.txt has bad lines, or with nothing ticked', async () => {
    const { user } = setup({ conflict: { diskText: '', diskModified: 2 } })
    expect(remove()).toBeDisabled()
    await user.click(box(/^um/)) // ticking changes nothing on disk
    expect(box(/^um/)).not.toBeChecked()
  })

  it('has Remove ticked off when nothing is ticked', async () => {
    const { user } = setup()
    await user.click(box(/^um/))
    await user.click(box(/^far/))
    expect(remove()).toBeDisabled()
  })

  it('keeps the comments at the top of the file when the first cut goes', async () => {
    const { user } = setup({}, '# Reel plan\na.mp4 1 2\na.mp4 0 1\n')
    await user.click(remove())
    expect(state.doc.cuts.map((cut) => cut.note)).toEqual(['Reel plan'])
  })

  it('says when there is nothing to remove, and shows nothing without a transcript', () => {
    setup({ transcripts: { 'a.mp4': transcript('a.mp4', 'all good here') } })
    expect(screen.getByText('No filler words, repeats, long pauses or retakes found.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove ticked' })).not.toBeInTheDocument()
  })

  it('is not there before any clip is transcribed', () => {
    setup({ transcripts: {} })
    expect(screen.queryByText('Clean-up')).not.toBeInTheDocument()
  })

  it('shows a retake with both takes, unticked, each with its own play button', async () => {
    const takes = { 'my talk.mp4': transcript('my talk.mp4', 'We built the tunnel. We built a tunnel.') }
    const { user } = setup({ transcripts: takes }, 'my talk.mp4 0 8\n')
    const group = within(screen.getByRole('group', { name: 'Retakes (1)' }))
    const tick = group.getByRole('checkbox', { name: 'Remove: We built the tunnel. 0:00' })
    expect(tick).not.toBeChecked()
    expect(tick).toHaveAccessibleDescription('Keep: We built a tunnel. 0:04')
    await user.click(group.getByRole('button', { name: 'Play the take to remove, at 0:00' }))
    expect(onPlay).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'retake' }), expect.objectContaining({ text: 'We built the tunnel.' }))
    await user.click(group.getByRole('button', { name: 'Play the take to keep, at 0:04' }))
    expect(onPlay).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'retake' }), expect.objectContaining({ text: 'We built a tunnel.' }))
    await user.click(tick)
    await user.click(remove())
    expect(times()).toEqual([[4, 8]])
    expect(state.past).toHaveLength(1)
  })
})
