import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useReducer, useRef } from 'react'
import type { Cut, Transcript, Word } from '../core/types'
import { projectReducer } from '../state/projectReducer'
import type { ProjectAction, ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { loadedState } from '../test/renderWithProject'
import { ScriptView } from './ScriptView'

/** Word i is said from i to i + 0.8 seconds, so the gap before word i is cut at i - 0.1. */
function transcript(clip: string, speaker: string | null, texts: string): Transcript {
  const words: Word[] = texts.split(' ').map((text, i) => ({ start: i, end: i + 0.8, text, speaker }))
  return { version: 1, clip, size: 1, language: 'en', words, peaks: [] }
}

const transcripts = {
  'a.mp4': transcript('a.mp4', 'Ann', 'one two three four five.'),
  'b.mp4': transcript('b.mp4', 'Bob', 'six seven eight'),
}
const CUTS = 'a.mp4 0 5\nb.mp4 0 3\n'

let state: ProjectState
let dispatch: (action: ProjectAction) => void
const onSeek = vi.fn()

function Harness({ initial, currentKey }: { initial: ProjectState; currentKey: string | null }) {
  const [current, send] = useReducer(projectReducer, initial)
  const clipboardRef = useRef<Cut[]>([])
  useEffect(() => {
    state = current // after each commit, so tests always read the latest state
    dispatch = (action) => act(() => send(action))
  })
  const api = { state: current, dispatch: send, store: null, openFolder: async () => {}, reopenRecent: async () => {} }
  return (
    <ProjectContext.Provider value={api}>
      <ScriptView onSeek={onSeek} currentKey={currentKey} clipboardRef={clipboardRef} />
    </ProjectContext.Provider>
  )
}

function setup(cuts = CUTS, overrides: Partial<ProjectState> = {}, currentKey: string | null = null) {
  const user = userEvent.setup()
  const initial = loadedState(cuts, { transcripts, ...overrides })
  const view = render(<Harness initial={initial} currentKey={currentKey} />)
  const move = (key: string | null) => view.rerender(<Harness initial={initial} currentKey={key} />)
  return { user, move }
}

const times = () => state.doc.cuts.map((cut) => [cut.file, cut.start, cut.end])
const word = (text: string) => screen.getByText(text, { selector: '[data-w]' })
const script = () => screen.getByRole('application', { name: 'Script' })
const shown = () => [...script().querySelectorAll('[data-w]')].map((el) => el.textContent?.trim()).join(' ')
const selected = () => [...script().querySelectorAll('.w--sel')].map((el) => el.textContent?.trim())
/** Drags from one word to another, which selects both and everything between. */
const drag = (user: ReturnType<typeof userEvent.setup>, from: string, to: string) =>
  user.pointer([{ keys: '[MouseLeft>]', target: word(from) }, { target: word(to) }, { keys: '[/MouseLeft]' }])

const WITHOUT_TWO = [['a.mp4', 0, 0.9], ['a.mp4', 1.9, 5], ['b.mp4', 0, 3]]
const UNTOUCHED = [['a.mp4', 0, 5], ['b.mp4', 0, 3]]

beforeEach(() => onSeek.mockClear())

describe('ScriptView', () => {
  it('shows the words that play, in paragraphs under their speakers', () => {
    setup()
    expect(shown()).toBe('one two three four five. six seven eight')
    expect(screen.getByText('Ann')).toBeInTheDocument()
    expect(screen.getByText('Bob')).toBeInTheDocument()
  })

  it('places the cursor on a click and seeks there, selecting nothing', async () => {
    const { user } = setup()
    await user.click(word('two'))
    expect(selected()).toEqual([])
    expect(word('two')).toHaveClass('w--caret')
    expect(onSeek).toHaveBeenCalledWith(expect.objectContaining({ file: 'a.mp4', index: 1 }))
    expect(script()).toHaveFocus()
  })

  it('selects by dragging, forwards and backwards', async () => {
    const { user } = setup()
    await drag(user, 'two', 'four')
    expect(selected()).toEqual(['two', 'three', 'four'])
    await drag(user, 'six', 'five.')
    expect(selected()).toEqual(['five.', 'six'])
    expect(onSeek).not.toHaveBeenCalled()
  })

  it('selects from the cursor to a Shift+clicked word', async () => {
    const { user } = setup()
    await user.click(word('two'))
    await user.keyboard('{Shift>}')
    await user.click(word('four'))
    await user.keyboard('{/Shift}')
    expect(selected()).toEqual(['two', 'three', 'four'])
  })

  it('selects one word on a double click', async () => {
    const { user } = setup()
    await user.dblClick(word('three'))
    expect(selected()).toEqual(['three'])
  })

  it('moves the cursor with the arrows, extends with Shift and clears with Escape', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{ArrowRight}{ArrowRight}')
    expect(word('two')).toHaveClass('w--caret')
    await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}')
    expect(selected()).toEqual(['two', 'three'])
    await user.keyboard('{Escape}')
    expect(selected()).toEqual([])
    expect(script().querySelector('.w--caret')).toBeNull()
  })

  it('jumps between paragraphs with Up and Down, and selects everything with Cmd+A', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(word('six')).toHaveClass('w--caret')
    await user.keyboard('{ArrowUp}')
    expect(word('one')).toHaveClass('w--caret')
    await user.keyboard('{Meta>}a{/Meta}')
    expect(selected()).toHaveLength(8)
  })

  it('seeks to the word at the cursor on Enter', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onSeek).toHaveBeenCalledWith(expect.objectContaining({ file: 'b.mp4', index: 0 }))
  })

  it.each(['{Delete}', '{Backspace}'])('removes the selection with %s', async (key) => {
    const { user } = setup()
    await drag(user, 'two', 'two')
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    await user.keyboard(key)
    expect(times()).toEqual(WITHOUT_TWO)
    expect(shown()).toBe('one three four five. six seven eight')
    expect(word('three')).toHaveClass('w--caret')
    expect(state.past).toHaveLength(1)
  })

  it('removes the word after the cursor with Delete and the one before with Backspace', async () => {
    const { user } = setup()
    await user.click(word('two'))
    await user.keyboard('{Delete}')
    expect(shown()).toBe('one three four five. six seven eight')
    await user.keyboard('{Backspace}')
    expect(shown()).toBe('three four five. six seven eight')
    expect(word('three')).toHaveClass('w--caret')
  })

  it('leaves the cuts alone when Delete has nothing to remove', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{Delete}{ArrowRight}{Backspace}')
    expect(times()).toEqual(UNTOUCHED)
    expect(state.past).toHaveLength(0)
  })

  it('shows removed words as a button that says how many, and restores them', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.keyboard('{Delete}')
    const restore = screen.getByRole('button', { name: 'Restore 2 removed words' })
    expect(restore).toHaveTextContent('… 2')
    await user.click(restore)
    expect(times()).toEqual(UNTOUCHED)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(script()).toHaveFocus()
  })

  it('restores from the keyboard without the script taking the key', async () => {
    const { user } = setup()
    await user.click(word('two'))
    await user.keyboard('{Delete}')
    act(() => screen.getByRole('button', { name: 'Restore 1 removed word' }).focus())
    await user.keyboard('{Enter}')
    expect(times()).toEqual(UNTOUCHED)
    expect(onSeek).toHaveBeenCalledTimes(1) // the first click only
  })

  it.each(['Meta', 'Control'])('moves words with %s+X and %s+V, and puts their text on the clipboard', async (mod) => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.keyboard(`{${mod}>}x{/${mod}}`)
    expect(shown()).toBe('one four five. six seven eight')
    expect(await navigator.clipboard.readText()).toBe('two three')
    await user.click(word('six'))
    await user.keyboard(`{${mod}>}v{/${mod}}`)
    expect(shown()).toBe('one four five. two three six seven eight')
    // the cursor is left after what was pasted
    expect(word('six')).toHaveClass('w--caret')
  })

  it('copies words with Cmd+C and pastes them over a selection', async () => {
    const { user } = setup()
    await drag(user, 'one', 'two')
    await user.keyboard('{Meta>}c{/Meta}')
    expect(shown()).toBe('one two three four five. six seven eight')
    expect(await navigator.clipboard.readText()).toBe('one two')
    await drag(user, 'seven', 'eight')
    await user.keyboard('{Meta>}v{/Meta}')
    expect(shown()).toBe('one two three four five. six one two')
  })

  it('pastes at the end when the cursor is after the last word', async () => {
    const { user } = setup()
    await drag(user, 'one', 'two')
    await user.keyboard('{Meta>}x{/Meta}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}{ArrowRight}')
    await user.keyboard('{Meta>}v{/Meta}')
    expect(shown()).toBe('three four five. six seven eight one two')
  })

  it('can paste back after everything is cut', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{Meta>}a{/Meta}{Meta>}x{/Meta}')
    expect(times()).toEqual([])
    await user.keyboard('{Meta>}v{/Meta}')
    expect(shown()).toBe('one two three four five. six seven eight')
  })

  it('does nothing when a selection is pasted onto itself', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.keyboard('{Meta>}c{/Meta}{Meta>}v{/Meta}')
    expect(times()).toEqual(UNTOUCHED)
    expect(state.past).toHaveLength(0)
  })

  it('pastes nothing that was not copied here', async () => {
    const { user } = setup()
    await navigator.clipboard.writeText('from elsewhere')
    await user.click(word('two'))
    await user.keyboard('{Meta>}v{/Meta}')
    expect(times()).toEqual(UNTOUCHED)
  })

  it('leaves undo to the app', async () => {
    const { user } = setup()
    act(() => script().focus())
    // the app listens on the window, so the script must let the key through
    const seen = vi.fn()
    window.addEventListener('keydown', seen)
    await user.keyboard('{Meta>}z{/Meta}')
    window.removeEventListener('keydown', seen)
    expect(seen.mock.calls.some(([event]) => event.key === 'z' && !event.defaultPrevented)).toBe(true)
  })

  it('drops a selection whose words changed underneath it, and keeps one whose words did not', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    dispatch({ type: 'externalCuts', text: 'a.mp4 0 5\nb.mp4 0 2\n', modified: 2 })
    expect(selected()).toEqual(['two', 'three'])
    dispatch({ type: 'externalCuts', text: 'b.mp4 0 3\na.mp4 0 5\n', modified: 3 })
    expect(selected()).toEqual([])
    await user.keyboard('{Delete}')
    expect(state.past).toHaveLength(0)
  })

  it.each([
    ['read-only', { readOnly: true }],
    ['in conflict', { conflict: { diskText: '', diskModified: 2 } }],
  ])('blocks edits while %s, but still copies', async (_, overrides) => {
    const cuts = 'a.mp4 0 0.9\na.mp4 1.9 5\n'
    const { user } = setup(cuts, overrides)
    expect(screen.getByRole('button', { name: 'Restore 1 removed word' })).toBeDisabled()
    await drag(user, 'three', 'four')
    await user.keyboard('{Delete}{Meta>}x{/Meta}')
    await user.keyboard('{Meta>}c{/Meta}')
    await user.click(word('one'))
    await user.keyboard('{Meta>}v{/Meta}{Backspace}{Delete}')
    expect(times()).toEqual([['a.mp4', 0, 0.9], ['a.mp4', 1.9, 5]])
    expect(await navigator.clipboard.readText()).toBe('three four')
  })

  it('marks the word being spoken, also after an edit, without it being lost', async () => {
    const { user, move } = setup()
    const [a, b] = state.doc.cuts
    move(`${a.id}:2`)
    expect(word('three')).toHaveAttribute('aria-current', 'true')
    await user.click(word('one'))
    await user.keyboard('{Delete}')
    expect(word('three')).toHaveAttribute('aria-current', 'true')
    move(`${b.id}:0`)
    expect(word('six')).toHaveAttribute('aria-current', 'true')
    expect(script().querySelectorAll('[aria-current]')).toHaveLength(1)
  })

  it('does not re-render the other paragraphs when words are deleted in one', async () => {
    let reads = 0
    const counted = transcript('b.mp4', 'Bob', 'six seven eight')
    for (const each of counted.words) {
      const { text } = each
      Object.defineProperty(each, 'text', { get: () => (reads++, text), enumerable: true })
    }
    // the second paragraph is from the same clip as the edit's later cuts, so their positions all move
    const { user } = setup(CUTS, { transcripts: { ...transcripts, 'b.mp4': counted } })
    const before = reads
    expect(before).toBeGreaterThan(0)
    fireEvent.mouseDown(word('two'))
    await user.keyboard('{Delete}')
    expect(state.doc.cuts).toHaveLength(3)
    // a paragraph reads its words' text each time it renders, and Bob's did not
    expect(reads).toBe(before)
  })

  it('shows a clip without a transcript as one block with its name', () => {
    setup('a.mp4 0 2\nb-roll.mp4 0 2\nb-roll.mp4 3 4\na.mp4 2 5\n')
    expect(screen.getAllByText(/b-roll\.mp4/)).toHaveLength(1)
    // words either side of the block are separate paragraphs
    expect(screen.getAllByText('Ann')).toHaveLength(2)
  })

  it('says how to get a script when there is no transcript', () => {
    setup(CUTS, { transcripts: {} })
    expect(screen.getByText('Start the render command to transcribe your clips.')).toBeInTheDocument()
  })

  it('says so when there are no cuts', () => {
    setup('')
    expect(screen.getByText(/No cuts yet/)).toBeInTheDocument()
  })
})
