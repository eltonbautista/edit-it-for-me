import { useRef, useState } from 'react'
import type { ClipboardEvent, FocusEvent, FormEvent, InputHTMLAttributes, KeyboardEvent } from 'react'
import { clipName } from '../core/clipName'
import { cleanText, correctWord, NAME_CHARS, renameSpeaker, setSpeaker, WORD_CHARS } from '../core/script'
import type { ScriptWord } from '../core/script'
import type { Transcript } from '../core/types'
import { useProject } from '../state/useProject'

type LineInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & { value: string; onText(text: string): void }

/** A one-line box, like a v-model input, that turns pasted line breaks into spaces (a plain input would drop them). */
function LineInput({ onText, ...input }: LineInputProps) {
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text')
    if (!/[\r\n]/.test(pasted)) return
    event.preventDefault()
    const box = event.currentTarget
    box.setRangeText(pasted.replace(/[\r\n]+/g, ' '), box.selectionStart ?? 0, box.selectionEnd ?? 0, 'end')
    onText(box.value)
  }
  return (
    <input {...input} type="text" autoFocus onFocus={(event) => event.target.select()} onPaste={onPaste}
      onChange={(event) => onText(event.target.value)} />
  )
}

interface WordEditorProps {
  /** Which transcript, and which word of it. */
  clip: string
  index: number
  onDone(refocus: boolean): void
}

/** The box a word is corrected in: Enter or leaving it saves, Escape cancels, and empty text is not saved. */
export function WordEditor({ clip, index, onDone }: WordEditorProps) {
  const { state, dispatch } = useProject()
  // the word as it was when the box opened
  const [original] = useState(() => state.transcripts[clip].words[index])
  const [text, setText] = useState(original.text)
  const [refused, setRefused] = useState(false)
  const closed = useRef(false)
  const empty = cleanText(text, WORD_CHARS) === ''

  const close = (refocus: boolean) => {
    closed.current = true
    onDone(refocus)
  }
  const save = (refocus: boolean) => {
    const transcript = state.transcripts[clip]
    if (transcript?.words[index] !== original) {
      const message = `transcripts/${clip}.json changed on disk, so your last correction was not saved`
      dispatch({ type: 'saveFailed', what: 'transcript', message })
    } else {
      const corrected = correctWord(transcript, index, text)
      if (corrected !== transcript) dispatch({ type: 'setTranscript', transcript: corrected })
    }
    close(refocus)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return // Enter and Escape belong to the input method until it has finished
    if (event.key === 'Escape') close(true)
    else if (event.key === 'Enter') {
      event.preventDefault()
      if (empty) setRefused(true)
      else save(true)
    }
  }
  const onBlur = (event: FocusEvent<HTMLInputElement>) => {
    // switching to another window also blurs, but the box stays the focused element then
    if (closed.current || document.activeElement === event.target) return
    if (empty) close(false)
    else save(false)
  }

  return (
    <LineInput className="word-edit" aria-label={`Correct the word ${original.text}`} aria-invalid={refused && empty}
      maxLength={WORD_CHARS} value={text} onText={setText} onKeyDown={onKeyDown} onBlur={onBlur} />
  )
}

interface SpeakerEditorProps {
  speaker: string | null
  /** The paragraph's words: all of one clip. */
  words: ScriptWord[]
  onDone(refocus: boolean): void
}

/** Names a speaker: everywhere they speak (the Enter key), or only in this paragraph. */
export function SpeakerEditor({ speaker, words, onDone }: SpeakerEditorProps) {
  const { state, dispatch } = useProject()
  const [name, setName] = useState(speaker ?? '')
  const [refused, setRefused] = useState(false)
  const empty = cleanText(name, NAME_CHARS) === ''

  const apply = (transcripts: Transcript[], change: (transcript: Transcript) => Transcript) => {
    if (empty) return setRefused(true)
    for (const transcript of transcripts) {
      const changed = change(transcript)
      if (changed !== transcript) dispatch({ type: 'setTranscript', transcript: changed })
    }
    onDone(true)
  }
  const everywhere = (event: FormEvent) => {
    event.preventDefault()
    apply(Object.values(state.transcripts), (t) => renameSpeaker(t, speaker, name))
  }
  const here = () => {
    const transcript = state.transcripts[clipName(words[0].file) as string]
    apply([transcript], (t) => setSpeaker(t, words.map((w) => w.index), name))
  }

  return (
    <form className="speaker-edit" onSubmit={everywhere} onKeyDown={(event) => event.key === 'Escape' && onDone(true)}>
      <LineInput aria-label="Speaker name" aria-invalid={refused && empty} maxLength={NAME_CHARS} value={name} onText={setName} />
      <button type="submit" className="btn">{speaker === null ? 'Name in every clip' : 'Rename in every clip'}</button>
      <button type="button" className="btn" onClick={here}>Only this paragraph</button>
      <button type="button" className="btn" onClick={() => onDone(true)}>Cancel</button>
    </form>
  )
}
