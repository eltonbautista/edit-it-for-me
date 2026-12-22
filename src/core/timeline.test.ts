import { totalLength, trimCut } from './cutOps'
import { parseCuts, serializeCuts } from './cutsFile'
import { scriptWords } from './script'
import { blockSeconds, frameStep, layout, peaksFor, trimEdge, UNKNOWN_SECONDS } from './timeline'
import type { Cut, Transcript } from './types'

const cut = (start: number, end: number | null, file = 'a.mp4'): Cut => ({ id: `${file}${start}`, file, start, end })

describe('layout', () => {
  it('puts the cuts end to end, adding up to the length of the edit', () => {
    const cuts = [cut(1, 3), cut(0, null, 'b.mp4'), cut(5, 5.5)]
    const durations = { 'a.mp4': 10, 'b.mp4': 4 }
    const blocks = layout(cuts, durations, 100)
    expect(blocks).toEqual([
      { cutIndex: 0, x: 0, width: 200 }, { cutIndex: 1, x: 200, width: 400 }, { cutIndex: 2, x: 600, width: 50 },
    ])
    expect(blocks.at(-1)!.x + blocks.at(-1)!.width).toBe(totalLength(cuts, durations) * 100)
  })

  it('gives every cut a block with a real size, whatever is known about its clip', () => {
    const cuts = [cut(2, null), cut(1, 3), cut(9, null, 'b.mp4'), cut(2, 9, 'b.mp4')]
    const blocks = layout(cuts, { 'b.mp4': 4 }, 10)
    // to the end of a clip of unknown length; an end that is known; starting past the clip's end; ending past it
    expect(blocks.map((b) => b.width)).toEqual([UNKNOWN_SECONDS * 10, 20, 8, 20])
    expect(blocks.every((b) => Number.isFinite(b.x) && b.width > 0)).toBe(true)
    expect(blockSeconds(cut(0, null, 'constructor'), undefined)).toBe(UNKNOWN_SECONDS)
  })
})

describe('peaksFor', () => {
  // twenty a second: 4 s whose loudness is the number of the peak
  const transcript: Transcript = { version: 1, clip: 'a.mp4', size: 1, language: 'en', words: [], peaks: Array.from({ length: 80 }, (_, i) => i) }

  it('takes the loudest peak of each column, from the cut’s part of the clip', () => {
    expect(peaksFor(cut(1, 2), transcript, 2)).toEqual([29, 39])
    expect(peaksFor(cut(1, 1.1), transcript, 4)).toEqual([20, 20, 21, 21])
  })

  it('goes to the end of the peaks for a cut to the end of the clip, and is silent past them', () => {
    expect(peaksFor(cut(3, null), transcript, 2)).toEqual([69, 79])
    expect(peaksFor(cut(3, 5), transcript, 2)).toEqual([79, 0])
  })

  it('has nothing to draw without a transcript or peaks', () => {
    expect(peaksFor(cut(0, 1), undefined, 4)).toEqual([])
    expect(peaksFor(cut(0, 1), { ...transcript, peaks: [] }, 4)).toEqual([])
    expect(peaksFor(cut(4, null), transcript, 4)).toEqual([0, 0, 0, 0])
  })
})

describe('trimEdge', () => {
  it('moves an edge', () => {
    expect(trimEdge(cut(1, 4), 'start', 2, 10)).toEqual({ start: 2 })
    expect(trimEdge(cut(1, 4), 'end', 3.25, 10)).toEqual({ end: 3.25 })
  })

  it('stops at the clip’s start and end and at the minimum length, with a change the cut accepts', () => {
    const each = [
      [cut(1, 4), 'start', -5, { start: 0 }], [cut(1, 4), 'start', 9, { start: 3.94 }],
      [cut(1, 4), 'end', 99, { end: 6.023 }], [cut(1, 4), 'end', 0, { end: 1.06 }],
      [cut(1, null), 'start', 99, { start: 5.963 }],
    ] as const
    for (const [from, side, to, patch] of each) {
      expect(trimEdge(from, side, to, 6.0236)).toEqual(patch)
      expect(() => trimCut(from, patch, 6.0236)).not.toThrow()
    }
  })

  it('leaves “end” as it is when dragged to the clip’s end, and writes a time when pulled back', () => {
    expect(trimEdge(cut(1, null), 'end', 99, 6)).toBeNull()
    expect(trimEdge(cut(1, null), 'end', 5, 6)).toEqual({ end: 5 })
  })

  it('changes nothing for an edge already there, or one that can’t be trimmed safely', () => {
    expect(trimEdge(cut(1, 4), 'start', 1, 10)).toBeNull()
    expect(trimEdge(cut(0, 4), 'start', -1, 10)).toBeNull()
    expect(trimEdge(cut(1, 4), 'end', 3, undefined)).toBeNull() // the clip's end is not known
    expect(trimEdge(cut(1, null), 'start', 2, undefined)).toBeNull()
    expect(trimEdge(cut(1, 4), 'start', 2, undefined)).toEqual({ start: 2 })
    expect(trimEdge(cut(8, null), 'end', 9, 6)).toBeNull() // starts past the clip's end
  })

  it('keeps the same words in the cut after saving and reloading', () => {
    const words = [0, 1, 2, 3].map((start) => ({ start, end: start + 0.0666, text: `w${start}`, speaker: null }))
    const transcripts = { 'a.mp4': { version: 1 as const, clip: 'a.mp4', size: 1, language: 'en', words, peaks: [] } }
    const trimmed = trimCut(cut(0, 4), trimEdge(cut(0, 4), 'start', 1.0333333, 10)!, 10)
    const saved = parseCuts(serializeCuts({ cuts: [trimmed], trailingComments: [] })).doc.cuts
    expect(saved[0].start).toBeCloseTo(trimmed.start, 9)
    expect(scriptWords(saved, transcripts).map((w) => w.index)).toEqual(scriptWords([trimmed], transcripts).map((w) => w.index))
  })
})

describe('frameStep', () => {
  it('adds up to the right number of frames over many presses, both ways', () => {
    for (const fps of [24, 25, 30, 60]) {
      let time = 1.95
      time = frameStep(time, 1, fps)
      const first = time
      for (let i = 0; i < fps * 90; i++) {
        const next = frameStep(time, 1, fps)
        expect(next).toBeGreaterThan(time)
        time = next
      }
      expect(time - first).toBeCloseTo(90, 2)
      for (let i = 0; i < fps * 90; i++) time = frameStep(time, -1, fps)
      expect(time).toBe(first)
    }
  })
})
