import { render, screen } from '@testing-library/react'
import type { Cut, Summary } from '../core/types'
import { SummaryNotes } from './SummaryNotes'

const summary: Summary = {
  version: 1,
  clips: [{
    file: 'river.mp4', duration: 30, width: 1920, height: 1080, hdr: false, hasAudio: true, scenes: [2, 5.5, 20],
    transcript: [
      { start: 4, end: 6, text: "the river's on fire" },
      { start: 12, end: 14, text: 'and now the boat' },
    ],
  }],
}
const cut = (patch: Partial<Cut> = {}): Cut => ({ id: 'c', file: 'river.mp4', start: 3, end: 8, ...patch })

describe('SummaryNotes', () => {
  it('shows only transcript lines that start inside the cut', () => {
    render(<SummaryNotes cut={cut()} summary={summary} />)
    expect(screen.getByText(/the river's on fire/)).toBeInTheDocument()
    expect(screen.queryByText(/and now the boat/)).not.toBeInTheDocument()
  })

  it('shows the scene changes inside the cut', () => {
    render(<SummaryNotes cut={cut()} summary={summary} />)
    expect(screen.getByText('Scene changes: 0:06')).toBeInTheDocument()
  })

  it('treats an open-ended cut as running to the end of the clip', () => {
    render(<SummaryNotes cut={cut({ end: null })} summary={summary} />)
    expect(screen.getByText(/and now the boat/)).toBeInTheDocument()
    expect(screen.getByText('Scene changes: 0:06 0:20')).toBeInTheDocument()
  })

  it('shows nothing when there is no summary, or none for this clip, or nothing inside the cut', () => {
    const { container, rerender } = render(<SummaryNotes cut={cut()} summary={null} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SummaryNotes cut={cut({ file: 'other.mp4' })} summary={summary} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<SummaryNotes cut={cut({ start: 25, end: 28 })} summary={summary} />)
    expect(container).toBeEmptyDOMElement()
  })
})
