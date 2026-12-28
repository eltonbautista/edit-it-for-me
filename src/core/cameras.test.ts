import { followRename, suggestMain } from './cameras'
import { renameSpeaker, setSpeaker } from './script'
import type { CameraAngle, Cut, Transcript } from './types'

const said = (clip: string, ...speakers: (string | null)[]): Transcript => ({
  version: 1, clip, size: 1, language: 'en', peaks: [],
  words: speakers.map((speaker, i) => ({ start: i, end: i + 0.8, text: 'word', speaker })),
})

const angles: CameraAngle[] = [{ file: './a.mp4', speaker: 'Speaker 1' }, { file: 'b.mp4', speaker: 'Speaker 2' }]
const talk = said('a.mp4', 'Speaker 1', 'Speaker 2', 'Speaker 1')

describe('cameras following a rename', () => {
  it('takes the new name when the main clip has no word by the old one any more', () => {
    expect(followRename(angles, talk, renameSpeaker(talk, 'Speaker 1', 'Ann'))).toEqual([{ file: './a.mp4', speaker: 'Ann' }, angles[1]])
    expect(followRename(angles, talk, setSpeaker(talk, [1], 'Bo'))).toEqual([angles[0], { file: 'b.mp4', speaker: 'Bo' }])
  })

  it('follows one speaker being renamed to another', () => {
    expect(followRename(angles, talk, renameSpeaker(talk, 'Speaker 2', 'Speaker 1'))[1].speaker).toBe('Speaker 1')
  })

  it('stays while the old name is still said, for another clip, and for a changed word', () => {
    expect(followRename(angles, talk, setSpeaker(talk, [0], 'Ann'))).toBe(angles)
    const other = said('b.mp4', 'Speaker 1')
    expect(followRename(angles, other, renameSpeaker(other, 'Speaker 1', 'Ann'))).toBe(angles)
    expect(followRename(angles, talk, { ...talk, words: talk.words.map((w) => ({ ...w, text: 'x' })) })).toBe(angles)
    expect(followRename([], talk, renameSpeaker(talk, 'Speaker 1', 'Ann'))).toEqual([])
  })
})

it('suggests the clip the edit holds most of as the main camera', () => {
  const cuts: Cut[] = [
    { id: '1', file: 'a.mp4', start: 0, end: 2 },
    { id: '2', file: './b.mp4', start: 0, end: 3 },
    { id: '3', file: 'a.mp4', start: 4, end: null },
  ]
  expect(suggestMain(['a.mp4', 'b.mp4'], cuts, {})).toBe('b.mp4')
  expect(suggestMain(['a.mp4', 'b.mp4'], cuts, { 'a.mp4': 10 })).toBe('a.mp4')
  expect(suggestMain(['c.mp4', 'd.mp4'], cuts, {})).toBe('c.mp4')
})
