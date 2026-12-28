import { act, render } from '@testing-library/react'
import { useEffect, useReducer, useRef } from 'react'
import type { ComponentProps } from 'react'
import type { Cut, Transcript } from '../core/types'
import { useKeptLayer } from '../hooks/useKeptLayer'
import { projectReducer } from '../state/projectReducer'
import type { ProjectAction, ProjectState } from '../state/projectReducer'
import { ProjectContext } from '../state/useProject'
import { loadedState } from '../test/renderWithProject'
import type { ScriptParagraph } from './ScriptParagraph'
import { ScriptView } from './ScriptView'

/** What each render gave the paragraphs. */
const given = vi.hoisted(() => [] as ComponentProps<typeof ScriptParagraph>[])
vi.mock('./ScriptParagraph', () => ({
  ScriptParagraph: (props: ComponentProps<typeof ScriptParagraph>) => {
    given.push(props)
    return null
  },
}))

const transcript: Transcript = {
  version: 1, clip: 'a.mp4', size: 1, language: 'en', peaks: [], words: [{ start: 0, end: 0.8, text: 'one', speaker: null }],
}

let dispatch: (action: ProjectAction) => void

function Harness({ initial }: { initial: ProjectState }) {
  const [state, send] = useReducer(projectReducer, initial)
  useEffect(() => {
    dispatch = send
  })
  const clipboardRef = useRef<Cut[]>([])
  const keptLayer = useKeptLayer()
  const api = { state, dispatch: send, store: null, openFolder: async () => {}, reopenRecent: async () => {}, openVersion: async () => {}, focusVersionRef: { current: false } }
  return (
    <ProjectContext.Provider value={api}>
      <ScriptView onSeek={() => {}} currentKey={null} clipboardRef={clipboardRef} keptLayer={keptLayer} />
    </ProjectContext.Provider>
  )
}

it('gives paragraphs the same handlers after an edit: one they keep would hold the whole script of its time', () => {
  render(<Harness initial={loadedState('a.mp4 0 5\n', { transcripts: { 'a.mp4': transcript } })} />)
  const first = given[0]
  act(() => dispatch({ type: 'edit', edit: { op: 'add', cut: { id: 'n', file: 'a.mp4', start: 0, end: 2 } } }))
  const last = given[given.length - 1]
  expect(last).not.toBe(first)
  expect(last.onDraft).toBe(first.onDraft)
  expect(last.onDone).toBe(first.onDone)
})
