import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useReducer, useRef } from 'react'
import { DEFAULT_SETTINGS } from '../core/types'
import type { AngleLayer, Cut, Layer, MediaLayer, TitleLayer, Transcript, Word } from '../core/types'
import { useKeptLayer } from '../hooks/useKeptLayer'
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
const sent: ProjectAction[] = []

function Harness({ initial, currentKey }: { initial: ProjectState; currentKey: string | null }) {
  const [current, send] = useReducer(projectReducer, initial)
  const clipboardRef = useRef<Cut[]>([])
  const keptLayer = useKeptLayer()
  useEffect(() => {
    state = current // after each commit, so tests always read the latest state
    dispatch = (action) => act(() => send(action))
  })
  const record = (action: ProjectAction) => {
    sent.push(action)
    send(action)
  }
  const api = { state: current, dispatch: record, store: null, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false } }
  return (
    <ProjectContext.Provider value={api}>
      <ScriptView onSeek={onSeek} currentKey={currentKey} clipboardRef={clipboardRef} keptLayer={keptLayer} />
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

const editor = () => screen.getByRole('textbox', { name: /^Correct the word/ })
const said = (clip: string) => state.transcripts[clip].words.map((w) => w.text).join(' ')
const speakers = (clip: string) => state.transcripts[clip].words.map((w) => w.speaker)
/** The clip of every transcript sent to be saved, in order. */
const corrected = () => sent.flatMap((a) => (a.type === 'setTranscript' ? [a.transcript.clip] : []))

const WITHOUT_TWO = [['a.mp4', 0, 0.9], ['a.mp4', 1.9, 5], ['b.mp4', 0, 3]]
const UNTOUCHED = [['a.mp4', 0, 5], ['b.mp4', 0, 3]]

beforeEach(() => {
  onSeek.mockClear()
  sent.length = 0
})

describe('ScriptView', () => {
  it('lets each paragraph take its direction from its own words, and follows it with the arrows', async () => {
    const user = userEvent.setup()
    setup()
    expect(script().querySelector('.para__text')).toHaveAttribute('dir', 'auto')
    const computed = window.getComputedStyle.bind(window)
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element) =>
      element.hasAttribute('data-w') ? ({ direction: 'rtl' } as CSSStyleDeclaration) : computed(element))
    await user.click(word('two'))
    const said = () => document.querySelector('[aria-live]')!.textContent
    await user.keyboard('{ArrowLeft}')
    expect(said()).toBe('Cursor before three')
    await user.keyboard('{ArrowRight}')
    expect(said()).toBe('Cursor before two')
    vi.restoreAllMocks()
  })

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
    expect(selected()).toHaveLength(1)
    expect(editor()).toHaveValue('three')
    expect(editor().closest('[data-w]')).toHaveClass('w--sel')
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

  it('seeks to the word at the cursor on Enter, and edits it', async () => {
    const { user } = setup()
    act(() => script().focus())
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(onSeek).toHaveBeenCalledWith(expect.objectContaining({ file: 'b.mp4', index: 0 }))
    expect(editor()).toHaveValue('six')
    expect(editor()).toHaveFocus()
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
    expect(screen.queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument()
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

  describe('correcting words', () => {
    it.each(['Enter', 'a double click'])('saves a correction made after %s, leaving the cuts alone', async (how) => {
      const { user } = setup()
      if (how === 'a double click') await user.dblClick(word('two'))
      else {
        await user.click(word('two'))
        await user.keyboard('{Enter}')
      }
      await user.keyboard('Kampot{Enter}')
      expect(said('a.mp4')).toBe('one Kampot three four five.')
      expect(corrected()).toEqual(['a.mp4'])
      expect(times()).toEqual(UNTOUCHED)
      expect(state.past).toHaveLength(0)
      expect(screen.queryByRole('textbox', { name: /^Correct/ })).not.toBeInTheDocument()
      expect(script()).toHaveFocus()
    })

    it('cancels with Escape, keeping the word selected', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.keyboard('wrong{Escape}')
      expect(corrected()).toEqual([])
      expect(word('two')).toHaveClass('w--sel')
      expect(script()).toHaveFocus()
    })

    it('refuses empty text and keeps the box open', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.keyboard('{Backspace}{Enter}')
      expect(editor()).toHaveAttribute('aria-invalid', 'true')
      expect(corrected()).toEqual([])
      await user.keyboard('to{Enter}')
      expect(said('a.mp4')).toBe('one to three four five.')
    })

    it('saves when the person clicks away, and drops an empty box', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.keyboard('to')
      await user.click(word('four'))
      expect(said('a.mp4')).toBe('one to three four five.')
      await user.dblClick(word('four'))
      await user.keyboard('{Backspace}')
      await user.click(word('one'))
      expect(said('a.mp4')).toBe('one to three four five.')
      expect(corrected()).toEqual(['a.mp4'])
    })

    it('turns pasted line breaks into spaces, within the length a word can be', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.paste('New\r\nYork\n')
      await user.keyboard('{Enter}')
      expect(said('a.mp4')).toBe('one New York three four five.')
      await user.dblClick(word('New York'))
      expect(editor()).toHaveAttribute('maxlength', '80')
    })

    it('can correct a word again, and the corrected word stays selected, spoken and copyable', async () => {
      const { user, move } = setup()
      const [a] = state.doc.cuts
      move(`${a.id}:1`)
      await user.dblClick(word('two'))
      await user.keyboard('to{Enter}')
      expect(word('to')).toHaveAttribute('aria-current', 'true')
      expect(word('to')).toHaveClass('w--sel')
      await user.dblClick(word('to'))
      await user.keyboard('too{Enter}')
      await user.keyboard('{Meta>}c{/Meta}')
      expect(await navigator.clipboard.readText()).toBe('too')
    })

    it('leaves the keys and clicks in the box to the box', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      onSeek.mockClear()
      await user.keyboard('{ArrowRight}{Backspace}{Meta>}a{/Meta}')
      await user.click(editor())
      expect(editor()).toHaveFocus()
      expect(times()).toEqual(UNTOUCHED)
      expect(onSeek).not.toHaveBeenCalled()
    })

    it('does not overwrite a word that changed on disk while it was being typed', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.keyboard('to')
      dispatch({ type: 'refreshed', transcripts: { 'a.mp4': transcript('a.mp4', 'Ann', 'uno dos tres cuatro cinco') } })
      expect(screen.queryByRole('textbox', { name: /^Correct/ })).not.toBeInTheDocument()
      expect(said('a.mp4')).toBe('uno dos tres cuatro cinco')
      expect(state.saveError).toEqual({ what: 'transcript', message: expect.stringContaining('"to" was not saved') })
    })

    it('saves a changed word when focus leaves the script', async () => {
      const { user } = setup()
      const elsewhere = document.body.appendChild(document.createElement('button')) // a tab, or a folder
      await user.dblClick(word('two'))
      await user.keyboard('to')
      await user.click(elsewhere)
      expect(said('a.mp4')).toBe('one to three four five.')
      elsewhere.remove()
    })

    it('works while the cut list is read-only', async () => {
      const { user } = setup(CUTS, { readOnly: true })
      await user.dblClick(word('two'))
      await user.keyboard('to{Enter}')
      expect(said('a.mp4')).toBe('one to three four five.')
    })

    it('does not re-render the other paragraphs', async () => {
      let reads = 0
      const counted = transcript('b.mp4', 'Bob', 'six seven eight')
      for (const each of counted.words) {
        const { text } = each
        Object.defineProperty(each, 'text', { get: () => (reads++, text), enumerable: true })
      }
      const { user } = setup(CUTS, { transcripts: { ...transcripts, 'b.mp4': counted } })
      const before = reads
      await user.dblClick(word('two'))
      await user.keyboard('to{Enter}')
      expect(said('a.mp4')).toContain('to')
      expect(reads).toBe(before)
    })
  })

  describe('speakers', () => {
    const ann = {
      'a.mp4': transcript('a.mp4', 'Ann', 'one two three four five.'),
      'b.mp4': transcript('b.mp4', 'Ann', 'six seven eight'),
    }

    it('renames a speaker in this clip only when Enter is pressed', async () => {
      const { user } = setup(CUTS, { transcripts: ann })
      await user.click(screen.getAllByRole('button', { name: 'Speaker Ann. Rename' })[0])
      expect(screen.getByRole('textbox', { name: 'Speaker name' })).toHaveValue('Ann')
      await user.keyboard('Anne{Enter}')
      expect(corrected()).toEqual(['a.mp4'])
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Anne'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Ann'))
      expect(times()).toEqual(UNTOUCHED)
      expect(screen.queryByRole('textbox', { name: 'Speaker name' })).not.toBeInTheDocument()
      expect(script()).toHaveFocus()
    })

    it('renames a speaker in every clip with that button', async () => {
      const { user } = setup(CUTS, { transcripts: ann })
      await user.click(screen.getAllByRole('button', { name: 'Speaker Ann. Rename' })[0])
      await user.keyboard('Anne')
      await user.click(screen.getByRole('button', { name: 'Rename in every clip' }))
      expect(corrected()).toEqual(['a.mp4', 'b.mp4'])
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Anne'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Anne'))
      expect(script()).toHaveFocus()
    })

    it('has no every-clip button with a single clip', async () => {
      const { user } = setup('a.mp4 0 5\n', { transcripts: { 'a.mp4': ann['a.mp4'] } })
      await user.click(screen.getByRole('button', { name: 'Speaker Ann. Rename' }))
      expect(screen.queryByRole('button', { name: /every clip/ })).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Rename' }))
      expect(corrected()).toEqual([]) // the name it had
    })

    it('changes only this paragraph', async () => {
      const { user } = setup(CUTS, { transcripts: ann })
      await user.click(screen.getAllByRole('button', { name: 'Speaker Ann. Rename' })[1])
      await user.keyboard('Bo')
      await user.click(screen.getByRole('button', { name: 'Only this paragraph' }))
      expect(corrected()).toEqual(['b.mp4'])
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Ann'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Bo'))
    })

    it('names a speaker who has no name yet', async () => {
      const { user } = setup('a.mp4 0 5\n', { transcripts: { 'a.mp4': transcript('a.mp4', null, 'one two') } })
      await user.click(screen.getByRole('button', { name: 'Name the speaker' }))
      await user.keyboard('Ann{Enter}')
      expect(speakers('a.mp4')).toEqual(['Ann', 'Ann'])
    })

    const open = (user: ReturnType<typeof userEvent.setup>, name = 'Ann') =>
      user.click(screen.getByRole('button', { name: `Speaker ${name}. Rename` }))
    const nameBox = () => screen.queryByRole('textbox', { name: 'Speaker name' })

    it('saves a changed name when the person goes back to the words, as Enter does', async () => {
      const { user } = setup(CUTS, { transcripts: ann })
      await user.click(screen.getAllByRole('button', { name: 'Speaker Ann. Rename' })[0])
      await user.keyboard('Anne')
      await user.click(word('seven'))
      expect(nameBox()).not.toBeInTheDocument()
      expect(corrected()).toEqual(['a.mp4'])
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Anne'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Ann'))
    })

    it.each(['box', 'button'])('saves a changed name when focus leaves the form from its %s', async (from) => {
      const { user } = setup()
      const elsewhere = document.body.appendChild(document.createElement('button')) // a tab, or a folder
      await open(user)
      await user.keyboard('Anne')
      if (from === 'button') {
        await user.tab()
        expect(corrected()).toEqual([]) // moving about inside the form saves nothing
      }
      await user.click(elsewhere)
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Anne'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Bob'))
      expect(elsewhere).toHaveFocus()
      elsewhere.remove()
    })

    it("saves the first name box when another speaker's is opened", async () => {
      const { user } = setup()
      await open(user)
      await user.keyboard('Anne')
      await open(user, 'Bob')
      expect(speakers('a.mp4')).toEqual(Array(5).fill('Anne'))
      expect(speakers('b.mp4')).toEqual(Array(3).fill('Bob'))
      expect(nameBox()).toHaveValue('Bob')
    })

    it.each(['', '  '])('drops an empty name box that is left (%j)', async (typed) => {
      const { user } = setup()
      await open(user)
      await user.keyboard(`{Backspace}${typed}`)
      await user.click(word('seven'))
      expect(nameBox()).not.toBeInTheDocument()
      expect(corrected()).toEqual([])
    })

    it('keeps the name box when only the window loses focus', async () => {
      const { user } = setup()
      await open(user)
      await user.keyboard('Anne')
      fireEvent.blur(screen.getByRole('textbox', { name: 'Speaker name' })) // the box stays the focused element
      expect(nameBox()).toHaveValue('Anne')
      expect(corrected()).toEqual([])
    })

    it('cancels with Escape or Cancel, and refuses an empty name', async () => {
      const { user } = setup()
      const open = () => user.click(screen.getByRole('button', { name: 'Speaker Ann. Rename' }))
      await open()
      await user.keyboard('Bo{Escape}')
      await open()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      await open()
      await user.keyboard('{Backspace}{Enter}')
      expect(screen.getByRole('textbox', { name: 'Speaker name' })).toHaveAttribute('aria-invalid', 'true')
      expect(corrected()).toEqual([])
    })
  })

  describe('a box that is open when cuts.txt changes outside', () => {
    let written = 1
    const rewrite = (text: string) => dispatch({ type: 'externalCuts', text, modified: ++written })
    const nameBox = () => screen.getByRole('textbox', { name: 'Speaker name' })
    /** Whether closing the tab now would ask first. */
    const asks = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }

    it.each([
      ['its cut is trimmed', 'a.mp4 2 5\nb.mp4 0 3\n'],
      ['its cut moves', 'b.mp4 0 3\na.mp4 0 5\n'],
      ['its cut is replaced', 'b.mp4 0 3\na.mp4 3 4\n'],
    ])('keeps what was typed when %s', async (_, text) => {
      const { user } = setup()
      await user.dblClick(word('four'))
      await user.keyboard('for')
      rewrite(text)
      expect(editor()).toHaveValue('for')
      expect(editor()).toHaveFocus()
      await user.keyboard('e{Enter}') // the box is where it was left, not selected anew
      expect(said('a.mp4')).toBe('one two three fore five.')
      expect(state.saveError).toBeNull()
    })

    it('says what was typed when the word is cut away, and changes nothing', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      await user.keyboard('TYPED')
      rewrite('b.mp4 0 3\n')
      expect(screen.queryByRole('textbox', { name: /^Correct/ })).not.toBeInTheDocument()
      expect(state.saveError).toEqual({ what: 'transcript', message: expect.stringContaining('"TYPED" was not saved') })
      expect(corrected()).toEqual([])
      expect(asks()).toBe(false)
      rewrite(CUTS) // and the box does not come back with the word
      expect(screen.queryByRole('textbox', { name: /^Correct/ })).not.toBeInTheDocument()
    })

    it('closes without a word when nothing was typed', async () => {
      const { user } = setup()
      await user.dblClick(word('two'))
      rewrite('b.mp4 0 3\n')
      expect(screen.queryByRole('textbox', { name: /^Correct/ })).not.toBeInTheDocument()
      expect(state.saveError).toBeNull()
    })

    it("keeps a speaker's new name while any of the paragraph is there, and says it when none is", async () => {
      const { user } = setup()
      await user.click(screen.getByRole('button', { name: 'Speaker Ann. Rename' }))
      await user.keyboard('Anne')
      rewrite('a.mp4 2 5\nb.mp4 0 3\n') // the first word is cut
      expect(nameBox()).toHaveValue('Anne')
      rewrite('b.mp4 0 3\n')
      expect(screen.queryByRole('textbox', { name: 'Speaker name' })).not.toBeInTheDocument()
      expect(state.saveError).toEqual({ what: 'transcript', message: expect.stringContaining('"Anne" was not saved') })
      expect(corrected()).toEqual([])
    })

    it.each([['word'], ['speaker']])('has closing the tab ask first while a changed %s box is open', async (kind) => {
      const { user } = setup()
      if (kind === 'word') await user.dblClick(word('two'))
      else await user.click(screen.getByRole('button', { name: 'Speaker Ann. Rename' }))
      expect(asks()).toBe(false)
      await user.keyboard('x')
      expect(asks()).toBe(true)
      await user.keyboard('{Escape}')
      expect(asks()).toBe(false)
    })
  })

  describe('comments of a first cut that a script edit removes', () => {
    const SRC = '# Reel plan\na.mp4 0 1\n# next\nb.mp4 0 3\n'
    const notes = () => state.doc.cuts.map((cut) => [cut.file, cut.note])

    it('move to the next cut on Delete', async () => {
      const { user } = setup(SRC)
      await user.click(word('one'))
      await user.keyboard('{Delete}')
      expect(notes()).toEqual([['b.mp4', 'Reel plan\nnext']])
    })

    it('stay at the top when something is pasted over it', async () => {
      const { user } = setup(SRC)
      await user.dblClick(word('seven'))
      await user.keyboard('{Escape}')
      await user.keyboard('{Meta>}c{/Meta}')
      await user.click(word('one'))
      await user.keyboard('{Shift>}{ArrowRight}{/Shift}{Meta>}v{/Meta}')
      expect(state.doc.cuts[0].note).toBe('Reel plan')
    })

    it('go along with the footage when it is cut to be moved', async () => {
      const { user } = setup(SRC)
      await user.dblClick(word('one'))
      await user.keyboard('{Escape}')
      await user.keyboard('{Meta>}x{/Meta}')
      expect(notes()).toEqual([['b.mp4', 'next']])
    })
  })

  describe('words that were moved', () => {
    it('get no button where they came from', () => {
      setup('a.mp4 0 0.9\na.mp4 1.9 5\na.mp4 0.9 1.9\n')
      expect(shown()).toBe('one three four five. two')
      expect(screen.queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument()
    })

    it('are not counted or brought back with the others', async () => {
      const { user } = setup('a.mp4 0 0.9\na.mp4 2.9 5\na.mp4 1.9 2.9\n')
      // offered both after 'one' and before 'three'
      await user.click(screen.getAllByRole('button', { name: 'Restore 1 removed word' })[0])
      expect(shown()).toBe('one two four five. three')
      expect(screen.queryByRole('button', { name: /^Restore/ })).not.toBeInTheDocument()
    })
  })

  describe('words removed at the edges', () => {
    it('restores them before the first word and after the last', async () => {
      const { user } = setup('a.mp4 1.9 3.9\n')
      expect(shown()).toBe('three four')
      const buttons = screen.getAllByRole('button', { name: /^Restore/ })
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Restore 2 removed words', 'Restore 1 removed word'])
      await user.click(buttons[0])
      expect(shown()).toBe('one two three four')
      expect(script()).toHaveFocus()
      await user.click(screen.getByRole('button', { name: 'Restore 1 removed word' }))
      expect(shown()).toBe('one two three four five.')
      expect(times()).toEqual([['a.mp4', 0, 5.1]])
      expect(state.past).toHaveLength(2)
    })

    it("stops a restore at the clip's length", async () => {
      const { user } = setup('a.mp4 0 3.9\n', { durations: { 'a.mp4': 4.85 } })
      await user.click(screen.getByRole('button', { name: 'Restore 1 removed word' }))
      expect(times()).toEqual([['a.mp4', 0, 4.85]])
    })

    it('is blocked with the other edits', () => {
      setup('a.mp4 1.9 3.9\n', { readOnly: true })
      for (const button of screen.getAllByRole('button', { name: /^Restore/ })) expect(button).toBeDisabled()
    })
  })

  describe('search', () => {
    const box = () => screen.getByRole('searchbox', { name: 'Search the script' })
    const marked = () => [...script().querySelectorAll('[data-found="current"]')].map((el) => el.textContent?.trim()).join(' ')
    const count = () => screen.getByRole('status').textContent
    const TWICE = 'a.mp4 0 5\nb.mp4 0 3\na.mp4 0 5\n'

    it('counts the matches and moves through them with the buttons and keys, round the ends', async () => {
      const { user } = setup(TWICE)
      await user.type(box(), 'THREE')
      expect(count()).toBe('1 of 2')
      expect(marked()).toBe('three')
      await user.click(screen.getByRole('button', { name: 'Next match' }))
      expect(count()).toBe('2 of 2')
      await user.click(screen.getByRole('button', { name: 'Next match' }))
      expect(count()).toBe('1 of 2')
      await user.click(screen.getByRole('button', { name: 'Previous match' }))
      expect(count()).toBe('2 of 2')
      await user.type(box(), '{Enter}')
      expect(count()).toBe('1 of 2')
      await user.keyboard('{Shift>}{Enter}{/Shift}')
      expect(count()).toBe('2 of 2')
    })

    it('finds a phrase across cuts and marks all of it', async () => {
      const { user } = setup()
      await user.type(box(), 'five six')
      expect(count()).toBe('1 of 1')
      expect(marked()).toBe('five. six')
      expect(script().querySelectorAll('[data-found]')).toHaveLength(2)
    })

    it('says when there is nothing, and clears with Escape', async () => {
      const { user } = setup()
      await user.type(box(), 'zebra')
      expect(count()).toBe('No matches')
      expect(screen.getByRole('button', { name: 'Next match' })).toBeDisabled()
      await user.keyboard('{Escape}')
      expect(box()).toHaveValue('')
      expect(count()).toBe('')
      expect(script().querySelectorAll('[data-found]')).toHaveLength(0)
    })

    it('stays right after an edit and a correction', async () => {
      const { user } = setup(TWICE)
      await user.type(box(), 'two')
      await user.click(screen.getByRole('button', { name: 'Next match' }))
      expect(count()).toBe('2 of 2')
      await user.click(screen.getAllByText('two', { selector: '[data-w]' })[0])
      await user.keyboard('{Delete}')
      // the match it was on is now the only one
      expect(count()).toBe('1 of 1')
      expect(marked()).toBe('two')
      await user.dblClick(word('seven'))
      await user.keyboard('two{Enter}')
      expect(count()).toBe('2 of 2')
      expect(script().querySelectorAll('[data-found]')).toHaveLength(2)
    })
  })

  it('shows a clip without a transcript as one block with its name', () => {
    setup('a.mp4 0 2\nb-roll.mp4 0 2\nb-roll.mp4 3 4\na.mp4 2 5\n')
    expect(screen.getAllByText(/b-roll\.mp4/)).toHaveLength(1)
    // words either side of the block are separate paragraphs
    expect(screen.getAllByText('Ann')).toHaveLength(2)
  })

  it('shows clips given by full path as separate blocks, each with its name', () => {
    setup('/a/first.mp4 0 1\n/a/second.mp4 0 1\n/a/second.mp4 2 3\n')
    expect([...script().querySelectorAll('.script__clip')].map((el) => el.textContent)).toEqual([
      '/a/first.mp4 no transcript', '/a/second.mp4 no transcript',
    ])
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

describe('ScriptView: titles', () => {
  const lopez: TitleLayer = { id: 't', file: 'a.mp4', start: 1, end: 2.8, kind: 'title', text: 'Maria Lopez', subtitle: 'Researcher', style: 'lower-third' }
  const add = () => screen.getByRole('button', { name: 'Add title' })
  const chip = () => screen.getByRole('button', { name: /^Title Maria Lopez/ })
  const chips = () => [...script().querySelectorAll('[data-layer]')]
  const field = (name: string) => screen.getByRole('textbox', { name })
  const save = () => screen.getByRole('button', { name: 'Save title' })

  it('adds one over the words selected', async () => {
    const { user } = setup()
    expect(add()).toBeDisabled()
    await drag(user, 'two', 'three')
    await user.click(add())
    expect(field('Title')).toHaveFocus()
    expect(screen.getByRole('form', { name: 'Add title' })).toHaveTextContent('two three')
    await user.type(field('Title'), 'Maria Lopez')
    await user.type(field('Second line'), 'Researcher')
    await user.click(save())
    expect(state.layers).toEqual([{ ...lopez, id: expect.any(String) }])
    expect(chip().nextElementSibling).toBe(word('two'))
    expect(screen.queryByRole('form')).toBeNull()
    expect(shown()).toBe('one two three four five. six seven eight')
  })

  it('can be a headline with one line', async () => {
    const { user } = setup()
    await drag(user, 'six', 'seven')
    await user.click(add())
    await user.type(field('Title'), '  Day   two  ')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Style' }), 'headline')
    await user.keyboard('{Enter}')
    await user.click(save())
    expect(state.layers[0]).toMatchObject({ file: 'b.mp4', start: 0, end: 1.8, text: 'Day two', subtitle: null, style: 'headline' })
    await user.click(screen.getByRole('button', { name: /^Title Day two/ }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Style' }), 'White box at the top')
    await user.click(save())
    expect(state.layers[0]).toMatchObject({ text: 'Day two', style: 'hook' })
  })

  it('takes no empty title', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.click(save())
    expect(field('Title')).toHaveAttribute('aria-invalid', 'true')
    expect(state.layers).toEqual([])
  })

  it('edits one from its chip, keeping what it does not know, and undo takes it back', async () => {
    const known = { ...lopez, note: 'from Claude' }
    const { user } = setup(CUTS, { layers: [known] })
    await user.click(chip())
    expect(screen.getByRole('form', { name: 'Edit title' })).toBeInTheDocument()
    expect(field('Title')).toHaveValue('Maria Lopez')
    await user.clear(field('Title'))
    await user.type(field('Title'), 'M. Lopez{Enter}')
    expect(state.layers).toEqual([{ ...known, text: 'M. Lopez' }])
    dispatch({ type: 'undo' })
    expect(state.layers).toEqual([known])
  })

  it('removes one, and undo brings it back', async () => {
    const { user } = setup(CUTS, { layers: [lopez] })
    await user.click(chip())
    await user.click(screen.getByRole('button', { name: 'Remove title' }))
    expect(state.layers).toEqual([])
    expect(chips()).toEqual([])
    dispatch({ type: 'undo' })
    expect(chips()).toHaveLength(1)
  })

  it('works by keyboard: Enter on the chip, Escape back to it', async () => {
    const { user } = setup(CUTS, { layers: [lopez] })
    chip().focus()
    await user.keyboard('{Enter}')
    expect(field('Title')).toHaveFocus()
    await user.keyboard('x{Escape}')
    expect(screen.queryByRole('form')).toBeNull()
    expect(chip()).toHaveFocus()
    expect(state.layers).toEqual([lopez])
  })

  it('lists a title whose words are gone, to be removed, and shows it again when they come back', async () => {
    const { user } = setup(CUTS, { layers: [lopez] })
    await drag(user, 'two', 'three')
    await user.keyboard('{Delete}')
    expect(chips()).toEqual([])
    const list = screen.getByRole('list', { name: 'Not in the script' })
    expect(list).toHaveTextContent('Maria Lopez')
    expect(list).toHaveTextContent('not in the edit')
    dispatch({ type: 'undo' })
    expect(chips()).toHaveLength(1)
    expect(screen.queryByRole('list', { name: 'Not in the script' })).toBeNull()
    await drag(user, 'two', 'three')
    await user.keyboard('{Delete}')
    await user.click(screen.getByRole('button', { name: 'Remove Maria Lopez' }))
    expect(state.layers).toEqual([])
  })

  it('keeps one chip over a removed word, and two when the footage is there twice', async () => {
    setup('a.mp4 0 1.9\na.mp4 2.9 5\na.mp4 0 5\n', { layers: [{ ...lopez, end: 3.8 }] })
    expect(chips()).toHaveLength(2)
  })

  it('shows none for a layer of another kind, and keeps it', async () => {
    const other = { id: 'b', file: 'a.mp4', start: 0, end: 5, kind: 'broll' }
    const { user } = setup(CUTS, { layers: [other] })
    expect(chips()).toEqual([])
    expect(screen.queryByRole('list', { name: 'Not in the script' })).toBeNull()
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.type(field('Title'), 'Hi{Enter}')
    expect(state.layers[0]).toBe(other)
  })

  it('shows its text only as text', () => {
    setup(CUTS, { layers: [{ ...lopez, text: '<img src=x>' }] })
    expect(screen.getByRole('button', { name: /^Title <img src=x>/ })).toHaveTextContent('<img src=x>')
    expect(script().querySelector('img')).toBeNull()
  })

  it('asks before another chip or Add button drops what was typed', async () => {
    const other = { ...lopez, id: 'u', start: 3, end: 3.8, text: 'Day two' }
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { user } = setup(CUTS, { layers: [lopez, other] })
    await user.click(chip())
    await user.type(field('Title'), ' PhD')
    await user.click(screen.getByRole('button', { name: /^Title Day two/ }))
    expect(field('Title')).toHaveValue('Maria Lopez PhD')
    await drag(user, 'six', 'seven')
    await user.click(add())
    expect(field('Title')).toHaveValue('Maria Lopez PhD')
    await user.click(screen.getByRole('button', { name: 'Add B-roll' }))
    expect(field('Title')).toHaveValue('Maria Lopez PhD')
    expect(ask).toHaveBeenCalledTimes(3)
    expect(state.layers).toEqual([lopez, other])

    ask.mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: /^Title Day two/ }))
    expect(field('Title')).toHaveValue('Day two')
    expect(state.layers).toEqual([lopez, other]) // nothing typed was saved
    ask.mockRestore()
  })

  it('does not ask when nothing was typed, and its own chip leaves the box as it is', async () => {
    const ask = vi.spyOn(window, 'confirm')
    const { user } = setup(CUTS, { layers: [lopez] })
    await user.click(chip())
    await drag(user, 'six', 'seven')
    await user.click(add())
    expect(field('Title')).toHaveValue('')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(chip())
    await user.type(field('Title'), ' PhD')
    await user.click(chip())
    expect(field('Title')).toHaveValue('Maria Lopez PhD')
    expect(ask).not.toHaveBeenCalled()
    ask.mockRestore()
  })

  it('saves only what was changed in the box, so a change made to the file meanwhile stays', async () => {
    const outside = (layer: TitleLayer, modified: number) =>
      dispatch({ type: 'externalLayers', read: { layers: [layer], modified } })
    const { user } = setup(CUTS, { layers: [lopez] })
    await user.click(chip())
    outside({ ...lopez, text: 'Maria L. Lopez', subtitle: 'Fixed' }, 2)
    await user.click(save())
    expect(state.layers).toEqual([{ ...lopez, text: 'Maria L. Lopez', subtitle: 'Fixed' }])

    await user.click(screen.getByRole('button', { name: /^Title Maria L/ }))
    outside({ ...lopez, text: 'M. Lopez', subtitle: 'Fixed again' }, 3)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Style' }), 'headline')
    await user.click(save())
    expect(state.layers).toEqual([{ ...lopez, text: 'M. Lopez', subtitle: 'Fixed again', style: 'headline' }])
  })

  it('puts what was typed over a change made to the same field meanwhile', async () => {
    const { user } = setup(CUTS, { layers: [lopez] })
    await user.click(chip())
    await user.clear(field('Title'))
    await user.type(field('Title'), 'Typed')
    dispatch({ type: 'externalLayers', read: { layers: [{ ...lopez, text: 'Outside', subtitle: 'Kept' }], modified: 2 } })
    await user.click(save())
    expect(state.layers).toEqual([{ ...lopez, text: 'Typed', subtitle: 'Kept' }])
  })

  it('takes no more once a project holds 500, and says why', async () => {
    const full = Array.from({ length: 500 }, (_, n): Layer => ({ id: `n${n}`, file: 'b.mp4', start: 1, end: 2, kind: 'future' }))
    const { user } = setup(CUTS, { layers: full })
    await drag(user, 'two', 'three')
    expect(add()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add B-roll' })).toBeDisabled()
    expect(screen.getByText(/the most a project holds/)).toBeInTheDocument()
    expect(add()).toHaveAccessibleDescription(/the most a project holds/)
    dispatch({ type: 'setLayers', layers: full.slice(1) })
    expect(add()).toBeEnabled()
    expect(screen.queryByText(/the most a project holds/)).toBeNull()
  })

  it('gives the focus to the script when a title is removed, from its box or from the list', async () => {
    const { user } = setup(CUTS, { layers: [lopez, { ...lopez, id: 'u', file: 'c.mp4', text: 'Gone' }] })
    chip().focus()
    await user.keyboard('{Enter}')
    screen.getByRole('button', { name: 'Remove title' }).focus()
    await user.keyboard('{Enter}')
    expect(script()).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Remove Gone' }))
    expect(script()).toHaveFocus()
  })

  it('takes no changes while layers.json can not be read', async () => {
    const { user } = setup(CUTS, { layers: [lopez], layersError: 'layers.json is not valid JSON' })
    await drag(user, 'two', 'three')
    expect(add()).toBeDisabled()
    await user.click(chip())
    expect(save()).toBeDisabled()
  })
})

describe('ScriptView: B-roll', () => {
  const shot: MediaLayer = { id: 'm', file: 'a.mp4', start: 1, end: 2.8, kind: 'media', media: 'stills/logo.png', from: 0, placement: 'corner' }
  const media = ['b.mp4', 'photo.jpg', 'stills/logo.png']
  const add = () => screen.getByRole('button', { name: 'Add B-roll' })
  const chip = () => screen.getByRole('button', { name: /^B-roll / })
  const picker = () => screen.getByRole('listbox', { name: 'File' })
  const save = () => screen.getByRole('button', { name: 'Save B-roll' })
  const from = () => screen.queryByRole('spinbutton', { name: 'Start at (seconds in)' })

  it('adds a video over the words selected, starting where it is told to', async () => {
    const { user } = setup(CUTS, { media })
    expect(add()).toBeDisabled()
    await drag(user, 'two', 'three')
    await user.click(add())
    expect(picker()).toHaveFocus()
    expect([...(picker() as HTMLSelectElement).options].map((o) => o.value)).toEqual(media)
    expect(from()).toBeNull()
    await user.selectOptions(picker(), 'b.mp4')
    await user.clear(from()!)
    await user.type(from()!, '2.5')
    await user.click(save())
    expect(state.layers).toEqual([{ ...shot, id: expect.any(String), media: 'b.mp4', from: 2.5, placement: 'full' }])
    expect(chip()).toHaveTextContent('b.mp4')
    expect(chip().nextElementSibling).toBe(word('two'))
  })

  it('adds a picture to the corner, with nowhere to start it', async () => {
    const { user } = setup(CUTS, { media })
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.selectOptions(picker(), 'stills/logo.png')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'corner')
    expect(from()).toBeNull()
    await user.click(save())
    expect(state.layers).toEqual([{ ...shot, id: expect.any(String) }])
  })

  it('takes nothing without a file', async () => {
    const { user } = setup(CUTS, { media })
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.click(save())
    expect(picker()).toHaveAttribute('aria-invalid', 'true')
    expect(state.layers).toEqual([])
  })

  it('says when there is nothing to choose', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.click(add())
    expect(screen.getByRole('form', { name: 'Add B-roll' })).toHaveTextContent('Put a video or picture in the folder')
  })

  it('edits and removes one from its chip, keeping what it does not know', async () => {
    const known = { ...shot, note: 'from Claude' }
    const { user } = setup(CUTS, { media, layers: [known] })
    await user.click(chip())
    expect(picker()).toHaveValue('stills/logo.png')
    await user.selectOptions(picker(), 'photo.jpg')
    await user.click(save())
    expect(state.layers).toEqual([{ ...known, media: 'photo.jpg' }])
    await user.click(chip())
    await user.click(screen.getByRole('button', { name: 'Remove B-roll' }))
    expect(state.layers).toEqual([])
    dispatch({ type: 'undo' })
    expect(chip()).toHaveTextContent('photo.jpg')
  })

  it('puts a picture above the head or behind whoever talks, at a spot', async () => {
    const { user } = setup(CUTS, { media })
    const spot = (name: string) => screen.queryByRole('combobox', { name })
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.selectOptions(picker(), 'photo.jpg')
    expect(spot('Where')).toBeNull()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'Popup')
    expect(spot('Where')).toHaveValue('top')
    await user.selectOptions(spot('Where')!, 'Under the chin')
    await user.click(save())
    expect(state.layers).toEqual([{ ...shot, id: expect.any(String), media: 'photo.jpg', placement: 'popup', spot: 'low' }])

    await user.click(chip())
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'Behind whoever talks')
    expect(spot('Where')).toBeNull()
    expect(spot('They stand')).toHaveValue('right') // a spot of the other placement means nothing here
    await user.click(save())
    expect(state.layers).toMatchObject([{ placement: 'behind', spot: 'right' }])

    await user.click(chip())
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'Corner')
    await user.click(save())
    expect(state.layers).toMatchObject([{ placement: 'corner', spot: null }])
  })

  it('is the user\'s own once it is changed, when it came up by itself', async () => {
    const auto: MediaLayer = { ...shot, placement: 'popup', spot: 'top', auto: true }
    const { user } = setup(CUTS, { media, layers: [auto], settings: { ...DEFAULT_SETTINGS, popups: 'above' } })
    await user.click(chip())
    expect(screen.getByRole('form')).toHaveTextContent('It came up by itself')
    await user.click(save())
    expect(state.layers).toEqual([auto])
    expect(state.layers[0].auto).toBe(true) // nothing was changed
    await user.click(chip())
    await user.selectOptions(picker(), 'photo.jpg')
    await user.click(save())
    expect(state.layers).toEqual([{ ...auto, media: 'photo.jpg', auto: undefined }])
    expect(state.layers[0]).not.toHaveProperty('auto')
  })

  it('says on its chip that the file is missing', async () => {
    const { user } = setup(CUTS, { media: ['b.mp4'], layers: [shot] })
    expect(chip()).toHaveAccessibleName('B-roll logo.png, file missing. Edit or remove')
    await user.click(chip())
    expect(picker()).toHaveValue('stills/logo.png')
    expect(screen.getByRole('option', { name: 'stills/logo.png (missing)' })).toBeInTheDocument()
  })

  it('lists one whose words are gone', async () => {
    const { user } = setup(CUTS, { media, layers: [shot] })
    await drag(user, 'two', 'three')
    await user.keyboard('{Delete}')
    const list = screen.getByRole('list', { name: 'Not in the script' })
    expect(list).toHaveTextContent('logo.png')
    expect(list).toHaveTextContent('not in the edit')
    await user.click(screen.getByRole('button', { name: 'Remove logo.png' }))
    expect(state.layers).toEqual([])
  })
})

describe('ScriptView: graphics', () => {
  const list: MediaLayer = {
    id: 'g', file: 'a.mp4', start: 1, end: 3, kind: 'media', media: 'graphics/card-1.png', from: 0, placement: 'popup', spot: 'top',
    card: { look: 'list', lines: ['Three tools', 'Figma', '', ''] }, auto: true,
  }
  const on = { ...DEFAULT_SETTINGS, popups: 'above' as const }
  const add = () => screen.getByRole('button', { name: 'Add graphic' })
  const chip = () => screen.getByRole('button', { name: /^Graphic / })
  const words = () => screen.getByRole('textbox', { name: 'Words' })
  const kind = () => screen.getByRole('combobox', { name: 'Kind' })
  const save = () => screen.getByRole('button', { name: 'Save graphic' })
  const type = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
    await user.clear(words())
    if (text) await user.type(words(), text)
  }

  it('adds one over the words selected, with those words in it, for long enough to be read', async () => {
    const { user } = setup()
    expect(add()).toBeDisabled()
    await drag(user, 'two', 'three')
    await user.click(add())
    expect(words()).toHaveFocus()
    expect(words()).toHaveValue('two three')
    expect(words()).toHaveAccessibleDescription(/a line for each part/i)
    await user.selectOptions(kind(), 'Number')
    expect(words()).toHaveAccessibleDescription(/what it counts/i)
    await type(user, ' 2 {Enter}and 3')
    await user.click(save())
    expect(state.layers).toEqual([{
      id: expect.any(String), file: 'a.mp4', start: 1, end: 3, kind: 'media', media: expect.stringMatching(/^graphics\/card-.+\.png$/), from: 0,
      placement: 'popup', spot: 'top', card: { look: 'number', lines: ['2', 'and 3'] },
    }])
    expect(chip()).toHaveTextContent('2 · and 3')
    expect(chip()).toHaveAccessibleName('Graphic 2 · and 3. Edit or remove') // that it is not drawn yet is no problem
  })

  it('goes behind whoever talks when the others do', async () => {
    const { user } = setup(CUTS, { settings: { ...on, popups: 'behind' } })
    await drag(user, 'two', 'three')
    await user.click(add())
    await user.click(save())
    expect(state.layers).toMatchObject([{ placement: 'behind', spot: 'right', card: { look: 'words', lines: ['two three'] } }])
  })

  it('starts where the others on that clip are, which leaves the face free, and goes back there', async () => {
    const { user } = setup(CUTS, { layers: [{ ...list, spot: 'low' }], settings: on })
    await drag(user, 'four', 'five.')
    await user.click(add())
    const where = () => screen.getByRole('combobox', { name: 'Where' })
    expect(where()).toHaveValue('low')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'Behind whoever talks')
    expect(screen.getByRole('combobox', { name: 'They stand' })).toHaveValue('right')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Placement' }), 'Popup')
    expect(where()).toHaveValue('low')
    await user.click(save())
    expect(state.layers[1]).toMatchObject({ placement: 'popup', spot: 'low' })
  })

  it('takes none without words, nor with more lines than are drawn', async () => {
    const { user } = setup()
    await drag(user, 'two', 'three')
    await user.click(add())
    await type(user, ' ')
    await user.click(save())
    expect(words()).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(words(), { target: { value: 'a\n'.repeat(8) + 'b' } })
    expect(words()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('8 lines')
    await user.click(save())
    expect(state.layers).toEqual([])
    await type(user, 'Hello')
    expect(words()).toHaveAttribute('aria-invalid', 'false')
  })

  it('makes one that came up by itself the user\'s own, drawn into another file', async () => {
    const { user } = setup(CUTS, { layers: [list], settings: on })
    expect(chip()).toHaveAccessibleName('Graphic 1. Figma, placed by itself. Edit or remove')
    await user.click(chip())
    expect(words()).toHaveValue('Three tools\nFigma\n\n')
    expect(screen.getByRole('form')).toHaveTextContent(/heard wrong, correct the word/)
    await type(user, 'Three tools{Enter}Framer{Enter}')
    await user.click(save())
    expect(state.layers).toEqual([{ ...list, auto: undefined, media: expect.stringMatching(/^graphics\/card-/), card: { look: 'list', lines: ['Three tools', 'Framer', ''] } }])
    expect(state.layers[0]).not.toHaveProperty('auto')
    expect((state.layers[0] as MediaLayer).media).not.toBe(list.media)
    dispatch({ type: 'undo' })
    expect(state.layers).toEqual([list]) // and the drawing there is of this one
  })

  it('keeps one that was only looked at as it is', async () => {
    const { user } = setup(CUTS, { layers: [list], settings: on })
    await user.click(chip())
    await user.click(save())
    expect(state.layers).toEqual([list])
  })

  it('removes one, and asks before what was typed is lost', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { user } = setup(CUTS, { layers: [list], settings: on })
    await user.click(chip())
    await user.type(words(), 'x')
    await drag(user, 'six', 'seven')
    await user.click(screen.getByRole('button', { name: 'Add title' }))
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('The graphic you are editing'))
    ask.mockRestore()
    await user.click(screen.getByRole('button', { name: 'Remove graphic' }))
    expect(state.layers).toEqual([])
  })

  it('shows none that came up by themselves while that is off, and keeps them', () => {
    const mine = { ...list, id: 'm', auto: undefined, card: { look: 'words' as const, lines: ['Mine'] } }
    setup(CUTS, { layers: [list, mine] })
    expect(chip()).toHaveTextContent('Mine')
    expect(state.layers).toHaveLength(2)
  })

  it('does not list those whose words were cut: they came up by themselves', async () => {
    const { user } = setup(CUTS, { layers: [list], settings: on })
    await drag(user, 'two', 'three')
    await user.keyboard('{Delete}')
    expect(screen.queryByRole('button', { name: /^Graphic / })).toBeNull()
    expect(screen.queryByRole('list', { name: 'Not in the script' })).toBeNull()
  })

  it('does not offer their drawings as B-roll', async () => {
    const { user } = setup(CUTS, { layers: [list], settings: on, media: ['b.mp4', 'graphics/card-1.png'] })
    await drag(user, 'six', 'seven')
    await user.click(screen.getByRole('button', { name: 'Add B-roll' }))
    expect([...(screen.getByRole('listbox', { name: 'File' }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(['b.mp4'])
  })
})

describe('ScriptView: cameras', () => {
  const angles = [{ file: 'a.mp4', speaker: 'Ann' }, { file: 'guest.mp4', speaker: 'Bob' }, { file: 'wide.mp4', speaker: null }]
  const settings = { ...DEFAULT_SETTINGS, angles }
  const change: AngleLayer = { id: 'c', file: 'a.mp4', start: 1, end: 2.8, kind: 'angle', show: 'guest.mp4' }
  const add = () => screen.getByRole('button', { name: 'Change camera' })
  const show = () => screen.getByRole('combobox', { name: 'Show' })
  const save = () => screen.getByRole('button', { name: 'Save camera change' })
  const chip = () => screen.getByRole('button', { name: /^Camera / })

  it('is not offered without cameras', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Change camera' })).toBeNull()
  })

  it('changes the camera over the words selected', async () => {
    const { user } = setup(CUTS, { settings })
    expect(add()).toBeDisabled()
    await drag(user, 'two', 'three')
    await user.click(add())
    expect(show()).toHaveFocus()
    expect(show()).toHaveValue('guest.mp4')
    expect([...show().querySelectorAll('option')].map((o) => o.textContent)).toEqual(
      ['a.mp4 (Ann)', 'guest.mp4 (Bob)', 'wide.mp4', 'Both at once', 'Second one in a corner'])
    expect(screen.getByRole('form', { name: 'Add camera change' })).toHaveTextContent('show after rendering')
    await user.selectOptions(show(), 'split')
    await user.click(save())
    expect(state.layers).toEqual([{ ...change, id: expect.any(String), show: 'split' }])
    expect(chip()).toHaveAccessibleName('Camera Both at once. Edit or remove')
    expect(chip().nextElementSibling).toBe(word('two'))
  })

  it('edits and removes one from its chip', async () => {
    const { user } = setup(CUTS, { settings, layers: [change] })
    expect(chip()).toHaveAccessibleName('Camera guest.mp4. Edit or remove')
    await user.click(chip())
    await user.selectOptions(show(), 'wide.mp4')
    await user.click(save())
    expect(state.layers).toEqual([{ ...change, show: 'wide.mp4' }])
    await user.click(chip())
    await user.click(screen.getByRole('button', { name: 'Remove camera change' }))
    expect(state.layers).toEqual([])
  })

  it('is offered only on the main camera\'s footage, and says why', async () => {
    const { user } = setup(CUTS, { settings })
    await drag(user, 'six', 'seven')
    expect(add()).toBeDisabled()
    expect(add()).toHaveAccessibleDescription('Camera changes go on the main camera, a.mp4. These words are from b.mp4.')
    await drag(user, 'two', 'three')
    expect(add()).toBeEnabled()
    expect(add()).toHaveAccessibleDescription('Select words first: another camera shows while they play')
  })

  it('marks one that names a camera that is gone, or sits off the main camera', async () => {
    const gone = { ...change, show: 'old.mp4' }
    const off = { ...change, id: 'o', file: 'b.mp4', start: 0, end: 1.8 }
    const { user } = setup(CUTS, { settings, layers: [gone, off] })
    expect(screen.getByRole('button', { name: 'Camera old.mp4, not one of the cameras. Edit or remove' })).toHaveClass('chip--missing')
    expect(screen.getByRole('button', { name: 'Camera guest.mp4, not on the main camera. Edit or remove' })).toHaveClass('chip--missing')
    await user.click(screen.getByRole('button', { name: /^Camera old/ }))
    expect(show()).toHaveValue('old.mp4')
    expect(show()).toHaveTextContent('old.mp4 (not one of the cameras)')
    expect(state.layers).toEqual([gone, off])
  })

  it('still shows them, to be removed, once the cameras are turned off', async () => {
    const { user } = setup(CUTS, { layers: [change] })
    await user.click(screen.getByRole('button', { name: 'Camera guest.mp4, not one of the cameras. Edit or remove' }))
    await user.click(screen.getByRole('button', { name: 'Remove camera change' }))
    expect(state.layers).toEqual([])
  })
})
