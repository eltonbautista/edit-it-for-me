import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { ShotRow } from './ShotRow'

const state = loadedState('river.mp4 0:05 0:12\n', { durations: { 'river.mp4': 30 } })
const cut = state.doc.cuts[0]

const show = (props: Partial<React.ComponentProps<typeof ShotRow>> = {}, s = state) =>
  renderWithProject(<ShotRow cut={cut} index={0} total={1} warnings={[]} {...props} />, s)

describe('ShotRow', () => {
  it('shows the file name, In, Out and the duration', () => {
    show()
    expect(screen.getByText('river.mp4')).toBeInTheDocument()
    expect(screen.getByLabelText('In')).toHaveValue('0:05.00')
    expect(screen.getByLabelText('Out')).toHaveValue('0:12.00')
    expect(screen.getByText('7.0s')).toBeInTheDocument()
  })

  it('shows "end" for an open-ended cut and counts to the clip length', () => {
    const open = loadedState('river.mp4 0:05 end\n', { durations: { 'river.mp4': 30 } })
    renderWithProject(<ShotRow cut={open.doc.cuts[0]} index={0} total={1} warnings={[]} />, open)
    expect(screen.getByLabelText('Out')).toHaveValue('end')
    expect(screen.getByText('25.0s')).toBeInTheDocument()
  })

  it("counts only up to the clip's end", () => {
    show({ cut: { id: 'x', file: 'a.mp4', start: 5, end: 500 } }, loadedState('a.mp4 5 500\n', { durations: { 'a.mp4': 30 } }))
    expect(screen.getByText('25.0s')).toBeInTheDocument()
  })

  it('trims when the In box is edited and left', async () => {
    const { dispatch } = show()
    const input = screen.getByLabelText('In')
    await userEvent.clear(input)
    await userEvent.type(input, '0:07')
    await userEvent.tab()
    expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'trim', index: 0, patch: { start: 7 } } })
  })

  it('accepts "end" in the Out box', async () => {
    const { dispatch } = show()
    const input = screen.getByLabelText('Out')
    await userEvent.clear(input)
    await userEvent.type(input, 'end')
    await userEvent.tab()
    expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'trim', index: 0, patch: { end: null } } })
  })

  it('puts the old value back and dispatches nothing for an invalid time', async () => {
    const { dispatch } = show()
    const input = screen.getByLabelText('In')
    await userEvent.clear(input)
    await userEvent.type(input, 'abc')
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
    expect(input).toHaveValue('0:05.00')
  })

  it('dispatches nothing when the time did not change', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByLabelText('In'))
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('leaves a time with thousandths alone when its boxes are only passed through', async () => {
    const fine = loadedState('a.mp4 1.033 4.567\n', { durations: { 'a.mp4': 30 } })
    const { dispatch } = renderWithProject(<ShotRow cut={fine.doc.cuts[0]} index={0} total={1} warnings={[]} />, fine)
    await userEvent.click(screen.getByLabelText('In'))
    await userEvent.tab()
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('disables the time boxes while the file is read-only', () => {
    show({}, { ...state, readOnly: true })
    expect(screen.getByLabelText('In')).toBeDisabled()
    expect(screen.getByLabelText('Out')).toBeDisabled()
  })

  it('selects the cut when clicked', async () => {
    const { dispatch } = show()
    await userEvent.click(screen.getByText('river.mp4'))
    expect(dispatch).toHaveBeenCalledWith({ type: 'select', id: cut.id })
  })

  describe('warnings', () => {
    it('says the clip is missing and keeps the times editable', () => {
      show({ warnings: [{ cutId: cut.id, kind: 'unknown-clip' }] })
      expect(screen.getByText('Clip not found in folder')).toBeInTheDocument()
      expect(screen.getByLabelText('In')).toBeEnabled()
      expect(screen.getByLabelText('Out')).toBeEnabled()
    })

    it('says when the cut ends after the clip does, and when it crosses the length cap', () => {
      show({ warnings: [{ cutId: cut.id, kind: 'past-end' }, { cutId: cut.id, kind: 'crosses-cap' }] })
      expect(screen.getByText("Ends after the clip's end")).toBeInTheDocument()
      expect(screen.getByText('Goes over the length cap')).toBeInTheDocument()
    })

    it("says when the browser can't play the clip", () => {
      show({ previewFailed: true })
      expect(screen.getByText("Can't preview in this browser · times typed by hand")).toBeInTheDocument()
    })
  })

  describe('drag and drop', () => {
    it('drops another row onto this one as a move', () => {
      const { dispatch } = show({ index: 2, total: 3 })
      const row = screen.getByRole('listitem')
      fireEvent.drop(row, { dataTransfer: { getData: (type: string) => (type === 'application/x-edit-it-cut' ? '0' : '') } })
      expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'move', from: 0, to: 2 } })
    })

    it('stores its own index when dragging starts', () => {
      show({ index: 1, total: 3 })
      const setData = vi.fn()
      fireEvent.dragStart(screen.getByRole('button', { name: 'Move cut 2' }), { dataTransfer: { setData } })
      expect(setData).toHaveBeenCalledWith('application/x-edit-it-cut', '1')
    })

    it('ignores a drop that is not a cut (a file from Finder, some text)', () => {
      const { dispatch } = show({ index: 2, total: 3 })
      fireEvent.drop(screen.getByRole('listitem'), { dataTransfer: { getData: (type: string) => (type === 'text/plain' ? 'hello' : '') } })
      expect(dispatch).not.toHaveBeenCalled()
    })

    it('cannot be dragged while read-only', () => {
      show({}, { ...state, readOnly: true })
      expect(screen.getByRole('button', { name: 'Move cut 1' })).toHaveAttribute('draggable', 'false')
    })
  })

  describe('by keyboard', () => {
    it('drags by the grip only, so text in the time boxes can be selected', () => {
      show()
      expect(screen.getByRole('listitem')).not.toHaveAttribute('draggable')
    })

    it.each([['{ArrowUp}', 0], ['{ArrowDown}', 2]])('moves the row with %s on its grip', async (key, to) => {
      const { dispatch } = show({ index: 1, total: 3 })
      screen.getByRole('button', { name: 'Move cut 2' }).focus()
      await userEvent.keyboard(key)
      expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'move', from: 1, to } })
    })

    it('selects the row with its name', async () => {
      const { dispatch } = show()
      screen.getByRole('button', { name: 'Select cut 1, river.mp4' }).focus()
      await userEvent.keyboard('{Enter}')
      expect(dispatch).toHaveBeenCalledWith({ type: 'select', id: cut.id })
    })

    it('walks the menu with the arrows and leaves it with Escape, back on its button', async () => {
      show()
      const toggle = screen.getByRole('button', { name: 'Actions for cut 1' })
      await userEvent.click(toggle)
      expect(screen.getByRole('menuitem', { name: 'Split' })).toHaveFocus()
      await userEvent.keyboard('{ArrowUp}')
      expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus()
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      expect(toggle).toHaveFocus()
    })

    it('keeps the focus on the row after a menu action', async () => {
      show()
      await userEvent.click(screen.getByRole('button', { name: 'Actions for cut 1' }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
      expect(screen.getByRole('button', { name: 'Actions for cut 1' })).toHaveFocus()
    })
  })

  describe('actions menu', () => {
    const open = async () => {
      const result = show()
      await userEvent.click(screen.getByRole('button', { name: 'Actions for cut 1' }))
      return result
    }

    it('splits at the middle of the cut', async () => {
      const { dispatch } = await open()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Split' }))
      expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'split', index: 0, at: 8.5 } })
    })

    it('duplicates', async () => {
      const { dispatch } = await open()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
      expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'duplicate', index: 0 } })
    })

    it('deletes', async () => {
      const { dispatch } = await open()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
      expect(dispatch).toHaveBeenCalledWith({ type: 'edit', edit: { op: 'remove', index: 0 } })
    })

    it('closes after choosing', async () => {
      await open()
      await userEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    it('has no actions while read-only', () => {
      show({}, { ...state, readOnly: true })
      expect(screen.getByRole('button', { name: 'Actions for cut 1' })).toBeDisabled()
    })
  })
})
