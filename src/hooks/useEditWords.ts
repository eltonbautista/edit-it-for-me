import { useMemo } from 'react'
import { editWords } from '../core/playback'
import { scriptWords } from '../core/script'
import { useProject } from '../state/useProject'

/** The words of the edit, timed from its start. */
export function useEditWords() {
  const { state } = useProject()
  const { doc, transcripts, durations } = state
  return useMemo(() => editWords(scriptWords(doc.cuts, transcripts), doc.cuts, durations), [doc.cuts, transcripts, durations])
}
