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
    const api = { state, dispatch, store: null, openFolder: async () => {}, reopenRecent: async () => {} }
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
  fireEvent.pointerMove(window, { buttons: 1, clientX: 300 + by })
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

  it('is one Tab stop, with up and down going between edges', () => {
    show()
    const stops = () => screen.getAllByRole('slider', { name: /Cut/ }).filter((each) => each.tabIndex === 0)
    expect(stops()).toEqual([edge('Cut 1 start')])
    act(() => edge('Cut 1 start').focus())
    key('Cut 1 start', 'ArrowDown')
    expect(edge('Cut 1 end')).toHaveFocus()
    key('Cut 1 end', 'ArrowDown')
    expect(edge('Cut 2 start')).toHaveFocus()
    expect(stops()).toEqual([edge('Cut 2 start')])
    key('Cut 2 start', 'ArrowUp')
    expect(edge('Cut 1 end')).toHaveFocus()
    key('Cut 1 end', 'End')
    expect(edge('Cut 2 end')).toHaveFocus()
    key('Cut 2 end', 'Home')
    expect(edge('Cut 1 start')).toHaveFocus()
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

  it('shows nothing without cuts', () => {
    const { container } = show('')
    expect(container).toBeEmptyDOMElement()
  })
})
