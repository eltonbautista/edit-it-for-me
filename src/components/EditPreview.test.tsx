import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { DEFAULT_SETTINGS } from '../core/types'
import type { Layer, ReelSettings, TitleLayer, Transcript } from '../core/types'
import { loadedState, renderWithProject } from '../test/renderWithProject'
import { EditPreview } from './EditPreview'

const transcript: Transcript = {
  version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [],
  words: ['We', 'slip', 'into', 'the', 'dark', 'tunnel.'].map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.25, speaker: null })),
}

function show(settings: Partial<ReelSettings> = {}, cuts = 'a.mp4 0 4\n', skipped: string[] = [], layers: Layer[] = []) {
  const listeners = new Set<(at: number) => void>()
  const player: CutPlayerApi = {
    videoRef: () => {}, playing: false, skipped, toggle: vi.fn(), seek: vi.fn(), playAround: vi.fn(), playTake: vi.fn(),
    onTick: (listener) => {
      listeners.add(listener)
      listener(0)
      return () => void listeners.delete(listener)
    },
  }
  const state = loadedState(cuts, { transcripts: { 'a.mp4': transcript }, settings: { ...DEFAULT_SETTINGS, ...settings }, layers })
  const result = renderWithProject(
    <>
      <textarea aria-label="Plan" />
      <button type="button">Other</button>
      <input type="checkbox" aria-label="Tick" />
      <EditPreview player={player} />
    </>,
    state,
  )
  return { ...result, player, tick: (at: number) => act(() => listeners.forEach((listener) => listener(at))) }
}
const caption = (container: HTMLElement) => container.querySelector('.caption')
const lines = (container: HTMLElement) => [...container.querySelectorAll('.caption__text > div')].map((line) => line.textContent)

describe('EditPreview', () => {
  it('plays and pauses with Space, without scrolling', async () => {
    const { player } = show()
    expect(fireEvent.keyDown(document.body, { key: ' ' })).toBe(false) // false: the default was prevented
    expect(player.toggle).toHaveBeenCalledTimes(1)
  })

  it('leaves Space to a focused button or tab, which it presses', async () => {
    const { player } = show()
    const button = screen.getByRole('button', { name: 'Other' })
    const click = vi.fn()
    button.addEventListener('click', click)
    button.focus()
    await userEvent.keyboard(' ')
    expect(click).toHaveBeenCalledTimes(1)
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('leaves Space to text fields and checkboxes', async () => {
    const { player } = show()
    await userEvent.type(screen.getByRole('textbox', { name: 'Plan' }), 'a b')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tick' }))
    await userEvent.keyboard(' ')
    expect(screen.getByRole('textbox', { name: 'Plan' })).toHaveValue('a b')
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('leaves Space to the buttons while there is nothing to play', () => {
    const { player } = show({}, '')
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Other' }), { key: ' ' })).toBe(true)
    expect(player.toggle).not.toHaveBeenCalled()
  })

  it('names only skipped clips that are still in the edit', () => {
    show({}, 'a.mp4 0 4\n', ['gone.mp4', 'a.mp4'])
    expect(screen.getByRole('status')).toHaveTextContent(/: a\.mp4$/)
  })

  it('says so when the render will be shorter than the preview', () => {
    const note = () => screen.queryByText(/the render/i)?.textContent
    const { unmount } = show()
    expect(note()).toBeUndefined()
    unmount()
    const pauses = show({ removeSilence: true, maxLength: 60 })
    expect(note()).toBe('Remove pauses is on, so the render will be shorter than this preview.')
    pauses.unmount()
    show({ maxLength: 60 })
    expect(note()).toBe('The render stops at the 60 s length cap, so it will be shorter than a longer preview.')
  })

  it('shows the caption for the moment, and none when captions are off', () => {
    const { container, tick } = show({ captions: true })
    expect(lines(container)).toEqual(['We slip into', 'the dark tunnel.'])
    tick(3)
    expect(caption(container)).toBeNull()
    expect(caption(show({ captions: false }).container)).toBeNull()
  })

  it('colours the word being said in the highlight style', () => {
    const { container, tick } = show({ captions: true, captionStyle: 'highlight', captionColor: '#00ff00' })
    tick(0.65)
    const lit = [...caption(container)!.querySelectorAll('span[style*="color"]')]
    expect(lit.map((span) => span.textContent!.trim())).toEqual(['into'])
  })

  it('shapes the frame as the reel', () => {
    const { container } = show({ aspect: '16:9' })
    expect(container.querySelector<HTMLElement>('.prev__frame')!.style.aspectRatio).toBe('16 / 9')
  })

  it('has no total to scrub until every clip is measured', () => {
    show({}, 'a.mp4 0 end\n')
    expect(screen.getByRole('slider', { name: 'Position in the edit' })).toBeDisabled()
  })
})

describe('EditPreview: titles', () => {
  const title: TitleLayer = { id: 't', file: 'a.mp4', start: 1, end: 2, kind: 'title', text: 'Maria Lopez', subtitle: 'Head of research at the Institute for Coastal Studies', style: 'lower-third' }
  const titles = (container: HTMLElement) => [...container.querySelectorAll('.title')]

  it('shows a title over its stretch of the edit, wrapped as the render wraps it', () => {
    const { container, tick } = show({}, 'a.mp4 0.5 4\n', [], [title])
    expect(titles(container)).toEqual([])
    tick(0.6)
    expect(titles(container)).toHaveLength(1)
    expect([...container.querySelectorAll('.title__box > div')].map((line) => line.textContent))
      .toEqual(['Maria Lopez', 'Head of research at the', 'Institute for Coastal Studies'])
    expect(titles(container)[0]).toHaveClass('title--lower-third')
    tick(1.6)
    expect(titles(container)).toEqual([])
  })

  it('makes room for the captions where they want the same place', () => {
    const both = [title, { ...title, id: 'h', style: 'headline' as const }]
    const { container, tick } = show({ captions: true, captionPosition: 'top' }, 'a.mp4 0 4\n', [], both)
    tick(1.2)
    expect(container.querySelector('.title--headline')).toHaveClass('title--moved')
    expect(container.querySelector('.title--lower-third')).not.toHaveClass('title--moved')
  })
})
