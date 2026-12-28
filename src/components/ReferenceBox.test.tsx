import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_SETTINGS } from '../core/types'
import { ProjectContext } from '../state/useProject'
import { MemoryStore } from '../store/MemoryStore'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { REFERENCE_POLL_MS, ReferenceBox } from './ReferenceBox'

const BREAKDOWN = {
  source: 'ref.mp4', title: 'Cafe in Hanoi', duration: 28.4, width: 1080, height: 1920, shots: [3, 2, 1, 1],
  pace: { count: 4, median: 1.5, shortest: 1, longest: 3, trend: 'speeding up' },
  tempo: { bpm: 75, onBeat: 0.8 }, sound: { loudness: -14 }, look: { brightness: 0.5, motion: 0.02 }, sheet: true,
}

const withReference = (reference: string | null, extra = {}) => ({ ...DEFAULT_SETTINGS, reference, ...extra })
const show = (settings = DEFAULT_SETTINGS, files: Record<string, string> = {}) => {
  const store = new MemoryStore({ name: 'trip', files })
  const view = renderWithProject(<ReferenceBox />, loadedState(null, { settings }), store)
  return { store, ...view }
}
const changed = (patch: object) => ({ type: 'setSettings', settings: { ...DEFAULT_SETTINGS, ...patch } })

describe('ReferenceBox', () => {
  it('explains what a reference is when there is none, and offers only the box', () => {
    show()
    expect(screen.getByText(/Paste a YouTube, Instagram or TikTok link/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Match its pacing' })).not.toBeInTheDocument()
  })

  it('saves a pasted link as the reference when the box loses focus', async () => {
    const { dispatch } = show()
    await userEvent.type(screen.getByLabelText('Reference link or file name'), '  https://www.tiktok.com/@a/video/1 ')
    await userEvent.tab()
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reference: 'https://www.tiktok.com/@a/video/1' }))
  })

  it('saves on Enter too, and does nothing when the text did not change', async () => {
    const { dispatch } = show(withReference('ref.mp4'))
    const box = screen.getByLabelText('Reference link or file name')
    expect(box).toHaveValue('ref.mp4')
    await userEvent.click(box)
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
    await userEvent.type(box, '2{Enter}')
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reference: 'ref.mp42' }))
  })

  it('follows a reference set outside the app, and writes nothing when only passed through', async () => {
    const { rerender, api, dispatch } = show()
    const box = screen.getByLabelText('Reference link or file name')
    await userEvent.click(box)
    const state = loadedState(null, { settings: withReference('ref.mp4') })
    rerender(<ProjectContext.Provider value={{ ...api, state }}><ReferenceBox /></ProjectContext.Provider>)
    expect(box).toHaveValue('ref.mp4')
    await userEvent.tab()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('tells you what to do while the render command has not measured it yet', async () => {
    show(withReference('ref.mp4'))
    expect(await screen.findByRole('status')).toHaveTextContent('Waiting for the render command')
  })

  it('shows the breakdown in plain words, the shot bars and the contact sheet', async () => {
    show(withReference('ref.mp4', { music: 'song.mp3' }), { 'style.json': JSON.stringify(BREAKDOWN), 'style-sheet.jpg': 'x' })
    expect(await screen.findByText('Cafe in Hanoi')).toBeInTheDocument()
    expect(screen.getByText(/Fast: 4 shots, usually 1\.5 s, speeding up as it goes/)).toBeInTheDocument()
    expect(screen.getByText('75 bpm, cuts land on the beat (80%)')).toBeInTheDocument()
    expect(screen.getByText('-14 LUFS')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Shot lengths, in order: 3\.0, 2\.0, 1\.0, 1\.0 seconds/ })).toBeInTheDocument()
    expect(screen.getByAltText(/Twelve frames from the reference/)).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(screen.getByText(/shapes your cuts to this rhythm .* and keeps them on the beat/)).toBeInTheDocument()
  })

  it('shows why a reference could not be used', async () => {
    show(withReference('https://x.y/v'), { 'style.json': JSON.stringify({ source: 'https://x.y/v', error: 'Could not fetch that link (login required).' }) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not fetch that link (login required).')
  })

  it("ignores a breakdown of an earlier reference and waits for the new one's", async () => {
    show(withReference('other.mp4'), { 'style.json': JSON.stringify(BREAKDOWN) })
    expect(await screen.findByRole('status')).toHaveTextContent('Waiting')
    expect(screen.queryByText('Cafe in Hanoi')).not.toBeInTheDocument()
  })

  it('says so when style.json is broken', async () => {
    show(withReference('ref.mp4'), { 'style.json': '{"source":"ref.mp4","pace":1}' })
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't read style.json")
  })

  it('turns pacing off and on', async () => {
    const { dispatch } = show(withReference('ref.mp4'))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Match its pacing' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reference: 'ref.mp4', matchPacing: false }))
  })

  it('removes the reference', async () => {
    const { dispatch } = show(withReference('ref.mp4'))
    await userEvent.click(screen.getByRole('button', { name: 'Remove reference' }))
    expect(dispatch).toHaveBeenLastCalledWith(changed({ reference: null }))
  })

  it('picks up the breakdown when the render command writes it later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { store } = show(withReference('ref.mp4'))
      expect(await screen.findByRole('status')).toBeInTheDocument()
      store.externalWrite('style.json', JSON.stringify(BREAKDOWN))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REFERENCE_POLL_MS + 50)
      })
      expect(await screen.findByText('Cafe in Hanoi')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not leak a picture URL for every look when nothing changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const revoked = vi.spyOn(URL, 'revokeObjectURL')
    try {
      show(withReference('ref.mp4'), { 'style.json': JSON.stringify(BREAKDOWN), 'style-sheet.jpg': 'x' })
      await screen.findByText('Cafe in Hanoi')
      const before = revoked.mock.calls.length
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REFERENCE_POLL_MS * 3 + 50)
      })
      expect(revoked.mock.calls.length).toBeGreaterThanOrEqual(before + 3) // each repeat look revoked its own copy
    } finally {
      revoked.mockRestore()
      vi.useRealTimers()
    }
  })
})
