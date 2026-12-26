import { act, fireEvent, render, screen } from '@testing-library/react'
import { useReducer } from 'react'
import { projectReducer } from '../state/projectReducer'
import type { ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { loadedState } from '../test/renderWithProject'
import { Timeline } from './Timeline'

const CUTS = 'a.mp4 1 5\nb.mp4 0 4\n'

/** The strip on the real reducer, 800 px wide (jsdom measures nothing), so these 8 s are 100 px each. */
function show(cuts = CUTS, overrides: Partial<ProjectState> = {}) {
  const listeners = new Set<(at: number) => void>()
  const onTick = (listener: (at: number) => void) => {
    listeners.add(listener)
    listener(0)
    return () => void listeners.delete(listener)
  }
  const onSeek = vi.fn()
  const initial = loadedState(cuts, { durations: { 'a.mp4': 6, 'b.mp4': 4 }, clips: ['a.mp4', 'b.mp4'], ...overrides })
  const now = { state: initial, dispatch: (() => {}) as React.Dispatch<Parameters<typeof projectReducer>[1]> }
  function Harness() {
    const [state, dispatch] = useReducer(projectReducer, initial)
    now.state = state
    now.dispatch = dispatch
    const api = { state, dispatch, store: null, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false } }
    return (
      <ProjectContext.Provider value={api}>
        <Timeline playing={false} onTick={onTick} onSeek={onSeek} />
      </ProjectContext.Provider>
    )
  }
  const result = render(<Harness />)
  return {
    ...result, now, onSeek,
    times: () => now.state.doc.cuts.map((cut) => [cut.start, cut.end]),
    tick: (at: number) => act(() => listeners.forEach((listener) => listener(at))),
  }
}

const edge = (name: string) => screen.getByRole('slider', { name })
function drag(name: string, by: number) {
  fireEvent.pointerDown(edge(name), { button: 0, clientX: 300 })
  // the first 3 px of a press are a click, so the pointer goes that much further
  fireEvent.pointerMove(window, { buttons: 1, clientX: 300 + by + 3 * Math.sign(by) })
}
const release = () => fireEvent.pointerUp(window)
const key = (name: string, k: string, more: object = {}) => fireEvent.keyDown(edge(name), { key: k, ...more })

describe('Timeline', () => {
  it('names each edge and its time', () => {
    show()
    expect(edge('Cut 1 start')).toHaveAttribute('aria-valuetext', '0:01.00')
    expect(edge('Cut 2 end')).toHaveAttribute('aria-valuetext', '0:04.00')
  })

  it('trims on release, as one undo step', () => {
    const { times, now } = show()
    drag('Cut 1 end', -150)
    expect(screen.getByText(/Cut 1 end 0:03\.50/)).toBeInTheDocument()
    expect(times()).toEqual([[1, 5], [0, 4]])
    release()
    expect(times()).toEqual([[1, 3.5], [0, 4]])
    expect(now.state.past).toHaveLength(1)
    act(() => now.dispatch({ type: 'undo' }))
    expect(times()).toEqual([[1, 5], [0, 4]])
  })

  it('stops a drag at the clip’s end and at the minimum length', () => {
    const { times } = show()
    drag('Cut 1 end', 900)
    release()
    expect(times()[0]).toEqual([1, 6])
    drag('Cut 2 start', 900)
    release()
    expect(times()[1]).toEqual([3.94, 4])
  })

  it('leaves the block where it is while its start is dragged', () => {
    const { container } = show()
    const before = edge('Cut 2 start').style.left
    expect(before).toBe('400px')
    drag('Cut 2 start', 50)
    expect(edge('Cut 2 start').style.left).toBe('450px')
    expect(edge('Cut 2 end').style.left).toBe('800px')
    expect(container.querySelector('.timeline__edge--drag')).toBe(edge('Cut 2 start'))
  })

  it('changes nothing for a drag that ends where it began, or that Escape cancels', () => {
    const { times, now } = show()
    drag('Cut 1 end', -100)
    fireEvent.pointerMove(window, { buttons: 1, clientX: 300 })
    release()
    drag('Cut 1 end', -100)
    fireEvent.keyDown(window, { key: 'Escape' })
    release()
    expect(times()[0]).toEqual([1, 5])
    expect(now.state.past).toEqual([])
    expect(now.state.dirty).toBe(false)
  })

  it('takes a press that moves 3 px or less for a click: focus, and nothing else', () => {
    const { times, now } = show('a.mp4 0 1800\na.mp4 1800 3600\n', { durations: { 'a.mp4': 3600 } })
    for (const moved of [-1, 1, -3, 3]) {
      fireEvent.pointerDown(edge('Cut 1 end'), { button: 0, clientX: 300 })
      fireEvent.pointerMove(window, { buttons: 1, clientX: 300 + moved })
      expect(edge('Cut 1 end')).toHaveAttribute('aria-valuenow', '1800')
      release()
    }
    expect(edge('Cut 1 end')).toHaveFocus()
    expect(times()[0]).toEqual([0, 1800])
    expect(now.state.past).toEqual([])
    expect(now.state.dirty).toBe(false)
  })

  it('follows the pointer from there without a jump', () => {
    const { times } = show() // 100 px a second
    fireEvent.pointerDown(edge('Cut 1 end'), { button: 0, clientX: 300 })
    fireEvent.pointerMove(window, { buttons: 1, clientX: 296 })
    expect(edge('Cut 1 end')).toHaveAttribute('aria-valuenow', '4.99')
    fireEvent.pointerMove(window, { buttons: 1, clientX: 295 })
    release()
    expect(times()[0]).toEqual([1, 4.98])
  })

  it('takes a cut written to run past its clip to end where the clip does', () => {
    const { times } = show('a.mp4 1 999\n') // 5 s of it play: 160 px a second
    expect(edge('Cut 1 end')).toHaveAttribute('aria-valuenow', '6')
    drag('Cut 1 end', -160)
    release()
    expect(times()).toEqual([[1, 5]])
  })

  it('moves the end of such a cut a frame from where the clip ends', () => {
    const { times } = show('a.mp4 1 999\n')
    key('Cut 1 end', 'ArrowLeft')
    expect(times()).toEqual([[1, 5.967]])
  })

  it('knows a clip however cuts.txt wrote it', () => {
    const { times } = show('./a.mp4 1 5\n')
    expect(edge('Cut 1 end')).toHaveAttribute('aria-disabled', 'false')
    expect(edge('Cut 1 end')).toHaveAttribute('aria-valuemax', '6')
    drag('Cut 1 end', -200) // one cut of 4 s: 200 px a second
    release()
    expect(times()).toEqual([[1, 4]])
  })

  it('drops a drag when the cuts change from outside, or a conflict appears', () => {
    const { times, now } = show()
    drag('Cut 1 end', -100)
    act(() => now.dispatch({ type: 'externalCuts', text: 'b.mp4 0 4\na.mp4 1 5\n', modified: 2 }))
    release()
    expect(times()).toEqual([[0, 4], [1, 5]])

    act(() => now.dispatch({ type: 'edit', edit: { op: 'remove', index: 0 } }))
    drag('Cut 1 end', -100)
    act(() => now.dispatch({ type: 'externalCuts', text: 'b.mp4 0 2\n', modified: 3 }))
    release()
    expect(times()).toEqual([[1, 5]])
    expect(edge('Cut 1 end')).toHaveAttribute('aria-disabled', 'true')
    drag('Cut 1 end', -100)
    release()
    key('Cut 1 end', 'ArrowLeft')
    expect(times()).toEqual([[1, 5]])
  })

  it('moves a focused edge a frame at a time, a held key being one undo step', () => {
    const { times, now } = show()
    key('Cut 1 end', 'ArrowLeft')
    expect(times()[0]).toEqual([1, 4.967])
    key('Cut 1 end', 'ArrowLeft', { repeat: true })
    key('Cut 1 end', 'ArrowLeft', { repeat: true })
    expect(times()[0]).toEqual([1, 4.9])
    expect(now.state.past).toHaveLength(1)
    fireEvent.keyUp(edge('Cut 1 end'), { key: 'ArrowLeft' })
    key('Cut 1 end', 'ArrowRight')
    expect(times()[0]).toEqual([1, 4.933])
    expect(now.state.past).toHaveLength(2)
  })

  it('does not fold a held key into an earlier edit when it could not move at first', () => {
    const { times, now } = show()
    key('Cut 2 start', 'ArrowRight')
    key('Cut 2 end', 'ArrowRight') // already at the clip's end
    key('Cut 2 end', 'ArrowRight', { repeat: true })
    key('Cut 2 end', 'ArrowLeft', { repeat: true })
    expect(now.state.past).toHaveLength(2)
    expect(times()[1]).toEqual([0.033, 3.967])
  })

  it('is one Tab stop, with Page Up and Page Down going between edges', () => {
    const { times } = show()
    const stops = () => screen.getAllByRole('slider', { name: /Cut/ }).filter((each) => each.tabIndex === 0)
    expect(stops()).toEqual([edge('Cut 1 start')])
    act(() => edge('Cut 1 start').focus())
    key('Cut 1 start', 'PageDown')
    expect(edge('Cut 1 end')).toHaveFocus()
    key('Cut 1 end', 'PageDown')
    expect(edge('Cut 2 start')).toHaveFocus()
    expect(stops()).toEqual([edge('Cut 2 start')])
    key('Cut 2 start', 'PageUp')
    expect(edge('Cut 1 end')).toHaveFocus()
    key('Cut 1 end', 'End')
    expect(edge('Cut 2 end')).toHaveFocus()
    key('Cut 2 end', 'Home')
    expect(edge('Cut 1 start')).toHaveFocus()
    expect(times()).toEqual([[1, 5], [0, 4]])
  })

  it('changes a focused edge with all four arrow keys, as a slider does', () => {
    const { times } = show()
    act(() => edge('Cut 1 end').focus())
    for (const [pressed, end] of [['ArrowDown', 4.967], ['ArrowLeft', 4.933], ['ArrowUp', 4.967], ['ArrowRight', 5]] as const) {
      key('Cut 1 end', pressed)
      expect(times()[0], pressed).toEqual([1, end])
      expect(edge('Cut 1 end')).toHaveFocus()
    }
  })

  it('does not move an edge it can’t trim safely', () => {
    const { times } = show('a.mp4 1 end\nc.mp4 0 3\n', { durations: {}, clips: ['a.mp4'] })
    for (const name of ['Cut 1 start', 'Cut 1 end', 'Cut 2 start', 'Cut 2 end']) {
      expect(edge(name)).toHaveAttribute('aria-disabled', 'true')
      drag(name, 40)
      release()
      key(name, 'ArrowRight')
    }
    expect(times()).toEqual([[1, null], [0, 3]])
  })

  it('seeks to the cut and time clicked', () => {
    const { container, onSeek } = show()
    fireEvent.pointerDown(container.querySelector('.timeline__track')!, { button: 0, clientX: 550 })
    expect(onSeek).toHaveBeenLastCalledWith(1, 1.5)
  })

  it('puts the playhead at the moment being played', () => {
    const { container, tick } = show()
    const head = () => container.querySelector<HTMLElement>('.timeline__playhead')!.style.transform
    tick(4.5)
    expect(head()).toBe('translateX(450px)')
    tick(8)
    expect(head()).toBe('translateX(800px)')
  })

  it('draws only the edges near what is on screen', () => {
    const many = Array.from({ length: 500 }, (_, i) => `a.mp4 ${i % 5} ${(i % 5) + 1}`).join('\n')
    show(many)
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '1' } }) // 200 px a second
    expect(screen.getAllByRole('slider', { name: /Cut/ }).length).toBeLessThan(20)
  })

  it('draws a cut’s sound where it plays, after zooming and scrolling too', () => {
    const bars: [x: number, tall: number][] = []
    const context = {
      setTransform() {}, fillText() {}, save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
      fillRect: (x: number, _y: number, width: number, tall: number) => void (width === 1 && bars.push([x, tall])),
    }
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    onTestFinished(() => canvas.mockRestore())
    /** Silent but for one loud twentieth of a second at `second`. */
    const heard = (clip: string, second: number) => ({
      version: 1 as const, clip, size: 1, language: 'en', words: [],
      peaks: Array.from({ length: 120 }, (_, i) => (i === second * 20 ? 100 : 0)),
    })
    const { container } = show(CUTS, { transcripts: { 'a.mp4': heard('a.mp4', 3), 'b.mp4': heard('b.mp4', 1) } })
    const scroller = container.querySelector('.timeline__scroll')!
    let left = 0 // jsdom does not scroll
    Object.defineProperty(scroller, 'scrollLeft', { get: () => left, set: (to: number) => {
      left = to
    } })
    const scroll = (to: number) => {
      bars.length = 0
      left = to
      fireEvent.scroll(scroller)
    }
    /** Where the loud bars are, on the canvas: its left edge is the left of what is on screen. */
    const loud = () => bars.filter(([, tall]) => tall === 44).map(([x]) => x)
    const from = (x: number, width: number) => Array.from({ length: width }, (_, i) => x + i)

    scroll(0) // 100 px a second: a's second 3 is 2 s into the edit, b's second 1 is 5 s into it
    expect(loud()).toEqual([...from(200, 5), ...from(500, 5)])
    scroll(150)
    expect(loud()).toEqual([...from(50, 5), ...from(350, 5)])
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '1' } }) // 200 px a second
    scroll(300)
    expect(loud()).toEqual([...from(100, 10), ...from(700, 10)])
    scroll(900)
    expect(loud()).toEqual(from(100, 10))
  })

  it('shows nothing without cuts', () => {
    const { container } = show('')
    expect(container).toBeEmptyDOMElement()
  })
})
