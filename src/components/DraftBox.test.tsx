import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DraftBox } from './DraftBox'

const show = (value = 'saved', onCommit: (text: string) => string | null | void = () => {}) => {
  const commit = vi.fn(onCommit)
  const view = render(<><DraftBox aria-label="Box" value={value} onCommit={commit} /><button>away</button></>)
  const rerender = (next: string) => view.rerender(<><DraftBox aria-label="Box" value={next} onCommit={commit} /><button>away</button></>)
  return { commit, rerender, box: screen.getByRole('textbox') }
}

describe('DraftBox', () => {
  it('commits what was typed on Enter, once, and keeps the focus', async () => {
    const { box, commit } = show()
    await userEvent.type(box, '!{Enter}')
    expect(box).toHaveFocus()
    await userEvent.tab()
    expect(commit.mock.calls).toEqual([['saved!']])
  })

  it('commits on leaving', async () => {
    const { box, commit } = show()
    await userEvent.type(box, '!')
    await userEvent.tab()
    expect(commit.mock.calls).toEqual([['saved!']])
  })

  it('writes nothing when it was not changed, even if the value changed meanwhile', async () => {
    const { box, commit, rerender } = show()
    await userEvent.click(box)
    rerender('from outside')
    expect(box).toHaveValue('from outside')
    await userEvent.keyboard('{Enter}')
    await userEvent.tab()
    expect(commit).not.toHaveBeenCalled()
  })

  it('writes nothing when what was typed is taken out again', async () => {
    const { box, commit, rerender } = show()
    await userEvent.type(box, '!{Backspace}')
    rerender('from outside')
    await userEvent.tab()
    expect(commit).not.toHaveBeenCalled()
    expect(box).toHaveValue('from outside')
  })

  it('keeps the text being typed when the value changes outside', async () => {
    const { box, commit, rerender } = show()
    await userEvent.type(box, '!')
    rerender('from outside')
    expect(box).toHaveValue('saved!')
    await userEvent.tab()
    expect(commit.mock.calls).toEqual([['saved!']])
  })

  it('puts the value back on Escape, and writes nothing', async () => {
    const { box, commit } = show()
    await userEvent.type(box, '!{Escape}')
    expect(box).toHaveValue('saved')
    expect(box).toHaveFocus()
    await userEvent.tab()
    expect(commit).not.toHaveBeenCalled()
  })

  it('keeps a text that is wrong, saying why, until it is changed', async () => {
    const { box } = show('', () => 'No good')
    await userEvent.type(box, 'x{Enter}')
    expect(box).toHaveValue('x')
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('No good')
    await userEvent.type(box, 'y')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  const closingAsks = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it.each(['{Enter}', '{Escape}', '{Backspace}'])('asks before the tab closes while something typed is not entered, until %s', async (key) => {
    const { box } = show()
    await userEvent.click(box)
    expect(closingAsks()).toBe(false)
    await userEvent.keyboard('!')
    expect(closingAsks()).toBe(true)
    await userEvent.keyboard(key)
    expect(closingAsks()).toBe(false)
  })

  it('goes on asking about a text that is wrong and still on screen', async () => {
    const { box } = show('', () => 'No good')
    await userEvent.type(box, 'x{Enter}')
    expect(closingAsks()).toBe(true)
  })

  it('stops asking when the value becomes what was typed', async () => {
    const { box, rerender } = show()
    await userEvent.type(box, '!')
    rerender('saved!')
    expect(closingAsks()).toBe(false)
  })

  it('stops asking when the box goes away', async () => {
    const view = render(<DraftBox aria-label="Box" value="" onCommit={() => {}} />)
    await userEvent.type(screen.getByRole('textbox'), 'x')
    expect(closingAsks()).toBe(true)
    view.unmount()
    expect(closingAsks()).toBe(false)
  })
})
