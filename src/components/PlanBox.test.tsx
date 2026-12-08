import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { MemoryStore } from '../store/MemoryStore'
import { PLAN_SAVE_DELAY_MS, PlanBox } from './PlanBox'

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(() => {
  vi.useRealTimers()
})

const setup = (files: Record<string, string> = {}) => {
  const store = new MemoryStore({ name: 'trip', files })
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
  const view = renderWithProject(<PlanBox />, loadedState(null), store)
  return { store, user, ...view }
}
const pause = () => act(() => vi.advanceTimersByTimeAsync(PLAN_SAVE_DELAY_MS + 50))

describe('PlanBox', () => {
  it('shows what plan.txt already says', async () => {
    setup({ 'plan.txt': 'open on the boat' })
    expect(await screen.findByDisplayValue('open on the boat')).toBeEnabled()
  })

  it('starts empty when there is no plan.txt', async () => {
    setup()
    const box = await screen.findByRole('textbox', { name: 'Editing plan' })
    expect(box).toHaveValue('')
    expect(box).toBeEnabled()
  })

  it('cannot be typed in until plan.txt has been read, so it never overwrites a plan it has not seen', () => {
    setup({ 'plan.txt': 'keep me' })
    expect(screen.getByRole('textbox', { name: 'Editing plan' })).toBeDisabled()
  })

  it('writes plan.txt once typing pauses, not on every key', async () => {
    const { store, user } = setup()
    await user.type(await screen.findByRole('textbox', { name: 'Editing plan' }), 'drop cut 4')
    expect(await store.readPlan()).toBeNull()
    expect(screen.getByText('Saving…')).toBeInTheDocument()
    await pause()
    expect((await store.readPlan())?.text).toBe('drop cut 4')
    expect(screen.getByText(/Saved to plan\.txt/)).toBeInTheDocument()
  })

  it('writes the latest text once, when several edits come close together', async () => {
    const { store, user } = setup()
    const write = vi.spyOn(store, 'writePlan')
    const box = await screen.findByRole('textbox', { name: 'Editing plan' })
    await user.type(box, 'one')
    await user.type(box, ' two')
    await pause()
    expect(write).toHaveBeenCalledTimes(1)
    expect(write).toHaveBeenCalledWith('one two')
  })

  it('writes text that is still waiting when the box goes away', async () => {
    const { store, user, unmount } = setup()
    await user.type(await screen.findByRole('textbox', { name: 'Editing plan' }), 'before I switch')
    unmount()
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect((await store.readPlan())?.text).toBe('before I switch')
  })

  it('says so when plan.txt cannot be written, and tries again on the next edit', async () => {
    const { store, user } = setup()
    const write = vi.spyOn(store, 'writePlan').mockRejectedValueOnce(new Error('disk full'))
    const box = await screen.findByRole('textbox', { name: 'Editing plan' })
    await user.type(box, 'a')
    await pause()
    expect(screen.getByText('Not saved: plan.txt could not be written')).toBeInTheDocument()
    await user.type(box, 'b')
    await pause()
    expect(write).toHaveBeenCalledTimes(2)
    expect((await store.readPlan())?.text).toBe('ab')
    expect(screen.getByText(/Saved to plan\.txt/)).toBeInTheDocument()
  })

  it('is locked, with a message, when plan.txt cannot be read', async () => {
    const store = new MemoryStore({ name: 'trip', files: {} })
    vi.spyOn(store, 'readPlan').mockRejectedValue(new Error('nope'))
    renderWithProject(<PlanBox />, loadedState(null), store)
    expect(await screen.findByText("Couldn't read plan.txt")).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Editing plan' })).toBeDisabled()
  })
})
