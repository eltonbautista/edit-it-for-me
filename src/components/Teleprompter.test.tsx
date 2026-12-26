import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Teleprompter } from './Teleprompter'

/** Animation frames run by hand: `advance` moves the clock on in 50 ms frames. */
let frames: FrameRequestCallback[] = []
let now = 0
const advance = (ms: number) =>
  act(() => {
    for (let at = 0; at <= ms; at += 50) {
      const due = frames
      frames = []
      for (const frame of due) frame(now)
      now += 50
    }
  })

beforeEach(() => {
  frames = []
  now = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
})
afterEach(() => vi.unstubAllGlobals())

const reduceMotion = () => vi.stubGlobal('matchMedia', () => ({ matches: true }))

async function setup() {
  const view = render(<Teleprompter recording={false} />)
  await userEvent.type(screen.getByRole('textbox', { name: 'Teleprompter text' }), 'Hello there')
  const record = (recording: boolean) => view.rerender(<Teleprompter recording={recording} />)
  const box = () => screen.getByRole('region', { name: 'Teleprompter' })
  return { record, box }
}

describe('Teleprompter', () => {
  it('scrolls the text at the chosen speed while recording', async () => {
    const { record, box } = await setup()
    fireEvent.change(screen.getByRole('slider', { name: 'Speed' }), { target: { value: '40' } })
    expect(frames).toEqual([])
    record(true)
    expect(box()).toHaveTextContent('Hello there')
    await advance(1000)
    expect(box().scrollTop).toBeCloseTo(40, 0)
  })

  it('pauses and carries on, from where the person scrolled to', async () => {
    const { record, box } = await setup()
    record(true)
    await advance(1000)
    await userEvent.click(screen.getByRole('button', { name: 'Pause scrolling' }))
    const at = box().scrollTop
    await advance(1000)
    expect(box().scrollTop).toBe(at)
    box().scrollTop = 500
    await userEvent.click(screen.getByRole('button', { name: 'Start scrolling' }))
    await advance(1000)
    expect(box().scrollTop).toBeGreaterThan(500)
  })

  it('takes Space on the text for pause, without letting it reach the player', async () => {
    const heard = vi.fn()
    window.addEventListener('keydown', heard)
    const { record, box } = await setup()
    record(true)
    heard.mockClear()
    box().focus()
    await userEvent.keyboard(' ')
    window.removeEventListener('keydown', heard)
    expect(heard).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Start scrolling' })).toBeInTheDocument()
  })

  it('does not move by itself where motion is to be reduced', async () => {
    reduceMotion()
    const { record, box } = await setup()
    record(true)
    await advance(1000)
    expect(box().scrollTop).toBe(0)
    await userEvent.click(screen.getByRole('button', { name: 'Start scrolling' }))
    await advance(1000)
    expect(box().scrollTop).toBeGreaterThan(0)
  })

  it('stops with the recording, keeps the text, and starts the next one from the top', async () => {
    const { record, box } = await setup()
    record(true)
    await advance(1000)
    record(false)
    expect(frames).toEqual([])
    expect(screen.getByRole('textbox', { name: 'Teleprompter text' })).toHaveValue('Hello there')
    record(true)
    expect(box().scrollTop).toBe(0)
  })

  it('sets the size of the text', async () => {
    const { record, box } = await setup()
    fireEvent.change(screen.getByRole('slider', { name: 'Text size' }), { target: { value: '32' } })
    record(true)
    expect(box()).toHaveStyle({ fontSize: '32px' })
  })
})
