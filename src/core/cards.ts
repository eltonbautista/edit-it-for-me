/**
 * Graphics made of a few words: what the app needs of assets/script/cards.py, which draws them. Change them together.
 */
import { joinWords, withoutStop } from './captions'
import { nameOf } from './clipName'
import { newId } from './id'
import { isMedia } from './layers'
import { cleanText } from './script'
import type { Card, Layer, MediaLayer } from './types'

/** B-roll that is a graphic: the render draws its picture. */
export type CardLayer = MediaLayer & { card: Card }
export const isCard = (layer: Layer): layer is CardLayer => isMedia(layer) && Boolean(layer.card)

/** LOOKS, MAX_LINES and MAX_CHARS in cards.py. */
export const CARD_LOOKS: Card['look'][] = ['number', 'words', 'list', 'versus', 'steps', 'quote', 'chat', 'search', 'emoji']
export const CARD_LINES = 8
export const CARD_CHARS = 100

/** For each kind its name, and what its lines are. */
export const LINES_OF: Record<Card['look'], { name: string; lines: string }> = {
  words: { name: 'Words', lines: 'A line for each part. The last one is marked.' },
  number: { name: 'Number', lines: 'The number, then on the next line what it counts.' },
  list: { name: 'List', lines: 'The title, then a line for each thing in it. An empty line is one still to come.' },
  steps: { name: 'Steps', lines: 'A line for each step.' },
  versus: { name: 'This or that', lines: 'The one, then on the next line the other.' },
  quote: { name: 'Quote', lines: 'What was said, then on the next line who said it.' },
  chat: { name: 'Chat', lines: 'The question, then on the next line the answer.' },
  search: { name: 'Search', lines: 'What is looked for.' },
  emoji: { name: 'Emoji', lines: 'The emoji, then on the next line a word or two, or nothing.' },
}

/**
 * A new file for the render to draw a card into. A card that is changed gets another one, so that a drawing in the
 * folder is always of what its layer says. cards.sweep deletes those that no layer names any more.
 */
export const cardFile = () => `graphics/card-${newId()}.png`

/** The drawings of cards among the files the layers show: the render's own, not pictures to choose from. */
export const drawings = (layers: Layer[]): Set<string> =>
  new Set(layers.filter(isCard).map((layer) => nameOf(layer.media)))

const INK = '#15171C'
const WHITE = '#FFFFFF'
const NIGHT = '#111318'

/** How light a colour looks, 0 to 1 (WCAG's relative luminance), and the contrast between two. */
function light(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const part = parseInt(colour.slice(at, at + 2), 16) / 255
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (one: string, other: string): number => {
  const [low, high] = [light(one), light(other)].sort((a, b) => a - b)
  return (high + 0.05) / (low + 0.05)
}

/** What to write in on the highlight colour, and in it on a dark card: white where it could hardly be read there. */
export const cardInks = (accent: string) => ({
  on: contrast(WHITE, accent) > contrast(INK, accent) ? WHITE : INK,
  bright: contrast(accent, NIGHT) >= 3 ? accent : WHITE,
})

/** The most characters put on a line of a new card. */
const SAID_CHARS = 28

/** Words that were said, as the lines of a new card for the user to cut down. */
export function saidLines(words: string[]): string[] {
  const lines: string[] = []
  for (const word of words) {
    const longer = joinWords([...lines.slice(-1), word])
    if (lines.length > 0 && longer.length <= SAID_CHARS) lines[lines.length - 1] = longer
    else lines.push(word)
  }
  const some = lines.slice(0, CARD_LINES)
  return some.map((line, i) => (i === some.length - 1 ? withoutStop(line) : line))
}

/** The lines of a card from what is typed, none when they are all empty. Only a list has use for empty ones at its end. */
export function cardLines(text: string, look: Card['look']): string[] {
  const lines = text.split('\n').map((line) => cleanText(line, CARD_CHARS))
  const last = lines.findLastIndex((line) => line !== '')
  return last < 0 ? [] : look === 'list' ? lines : lines.slice(0, last + 1)
}

/**
 * What a card says, on one line. Of a list it is the newest thing: one that grows as it is said is a graphic for each,
 * and they would all begin the same.
 */
export function cardText({ look, lines }: Card): string {
  const newest = look === 'list' ? lines.findLastIndex((line) => line.trim() !== '') : 0
  if (newest > 0) return `${newest}. ${lines[newest]}`
  return lines.filter((line) => line.trim() !== '').join(look === 'emoji' ? ' ' : ' · ')
}
