import cases from '../../assets/script/tests/layers_cases.json'
import { CARD_CHARS, CARD_LINES, CARD_LOOKS, cardFile, cardInks, cardLines, cardText, drawings, LINES_OF, saidLines } from './cards'
import type { Layer, MediaLayer } from './types'

const graphic = (more: Partial<MediaLayer> = {}): MediaLayer => ({
  id: 'g', file: 'a.mp4', start: 0, end: 2, kind: 'media', media: 'graphics/card-1.png', from: 0, placement: 'popup',
  card: { look: 'words', lines: ['Hello'] }, ...more,
})

describe('the lines of a card, from what is typed', () => {
  it('are cleaned one by one, with none left hanging at the end', () => {
    expect(cardLines(' 3  000 \nusers\u0007 \n \n', 'number')).toEqual(['3 000', 'users'])
  })

  it('keep an empty one before others, as in a list without a title', () => {
    expect(cardLines('\nMakers\nTheir tools', 'list')).toEqual(['', 'Makers', 'Their tools'])
  })

  it('keep those of a list that are still to come', () => {
    expect(cardLines('Three tools\nFigma\n\n', 'list')).toEqual(['Three tools', 'Figma', '', ''])
  })

  it('are none when there is nothing to draw', () => {
    expect(cardLines('  \n\n', 'words')).toEqual([])
    expect(cardLines(' \n', 'list')).toEqual([])
  })

  it('hold what the render takes, a long one being cut', () => {
    const [line] = cardLines('x'.repeat(CARD_CHARS + 20), 'words')
    expect(line).toHaveLength(CARD_CHARS)
    expect(cardLines('a\n'.repeat(CARD_LINES + 3), 'steps')).toHaveLength(CARD_LINES + 3) // refused by the box, not cut
  })
})

describe('the lines of a new card, from what was said', () => {
  it('are one for a few words, without the stop at the end', () => {
    expect(saidLines(['You', 'get', 'better.'])).toEqual(['You get better'])
    expect(saidLines([])).toEqual([])
  })

  it('are short, and no more than a card has', () => {
    const lines = saidLines('we wrote every idea on a card and then we threw half of them away, which took a whole day. '.repeat(6).trim().split(' '))
    expect(lines).toHaveLength(CARD_LINES)
    expect(lines.slice(0, 2)).toEqual(['we wrote every idea on a', 'card and then we threw half'])
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(28)
  })

  it('take a word longer than a line as it is', () => {
    const long = 'x'.repeat(40)
    expect(saidLines(['a', long, 'b'])).toEqual(['a', long, 'b'])
  })
})

describe('what a card says, on one line', () => {
  it('leaves out what is empty', () => {
    expect(cardText({ look: 'steps', lines: ['', 'Record', ' ', 'Post'] })).toBe('Record · Post')
    expect(cardText({ look: 'emoji', lines: ['☕️', 'coffee'] })).toBe('☕️ coffee')
  })

  it('is the newest thing of a list, which grows by one graphic for each', () => {
    expect(cardText({ look: 'list', lines: ['Three tools', 'Figma', '', ''] })).toBe('1. Figma')
    expect(cardText({ look: 'list', lines: ['', 'Figma', 'Framer', ''] })).toBe('2. Framer')
    expect(cardText({ look: 'list', lines: ['Three tools', '', ''] })).toBe('Three tools')
  })
})

describe('the file a card is drawn into', () => {
  it('is another one each time, where cards.py may write and clears up after itself', () => {
    expect(cardFile()).toMatch(/^graphics\/card-[\w-]+\.png$/)
    expect(cardFile()).not.toBe(cardFile())
  })

  it('is told apart from the pictures in the folder', () => {
    const picture = graphic({ id: 'p', media: 'stills/logo.png', card: null })
    const layers: Layer[] = [graphic({ media: './graphics/card-1.png' }), picture, { ...picture, id: 'q', card: undefined }]
    expect([...drawings(layers)]).toEqual(['graphics/card-1.png'])
  })
})

describe('what the words of a card are written in', () => {
  it.each(cases.inks.cases)('is as in the render, where the highlight colour is $accent', ({ accent, on, bright }) => {
    expect(cardInks(accent)).toEqual({ on, bright })
  })
})

it('says of every kind what its lines are', () => {
  for (const look of CARD_LOOKS) expect(LINES_OF[look].name && LINES_OF[look].lines).toBeTruthy()
})
