import { useRef, useState } from 'react'
import type { ClipboardEvent, FocusEvent, FormEvent, InputHTMLAttributes, KeyboardEvent } from 'react'
import { clipName } from '../core/clipName'
import { cleanText, correctWord, NAME_CHARS, renameSpeaker, setSpeaker, WORD_CHARS } from '../core/script'
import type { ScriptWord } from '../core/script'
import type { Transcript } from '../core/types'
import { useProject } from '../state/useProject'

type LineInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> & { value: string; onText(text: string): void }

/** A one-line box, like a v-model input, that turns pasted line breaks into spaces (a plain input would drop them). */
function LineInput({ onText, selectAll, ...input }: LineInputProps & { selectAll: boolean }) {
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text')
    if (!/[\r\n]/.test(pasted)) return
    event.preventDefault()
    const box = event.currentTarget
    box.setRangeText(pasted.replace(/[\r\n]+/g, ' '), box.selectionStart ?? 0, box.selectionEnd ?? 0, 'end')
    onText(box.value)
  }
  return (
    <input {...input} type="text" autoFocus onFocus={(event) => selectAll && event.target.select()} onPaste={onPaste}
      onChange={(event) => onText(event.target.value)} />
  )
}

interface WordEditorProps {
  /** Which transcript, and which word of it. */
  clip: string
  index: number
  /** The text in the box, held by the caller so that it outlives the box. */
  draft: string
  onDraft(text: string): void
  onDone(refocus: boolean): void
}

/** The box a word is corrected in: Enter or leaving it saves, Escape cancels, and empty text is not saved. */
export function WordEditor({ clip, index, draft: text, onDraft, onDone }: WordEditorProps) {
  const { state, dispatch } = useProject()
  const original = state.transcripts[clip].words[index].text
  // nothing typed yet: the box opens with its text selected
  const [untouched] = useState(() => text === original)
  const [refused, setRefused] = useState(false)
  const closed = useRef(false)
  const empty = cleanText(text, WORD_CHARS) === ''

  const close = (refocus: boolean) => {
    closed.current = true
    onDone(refocus)
  }
  const save = (refocus: boolean) => {
    const transcript = state.transcripts[clip]
    const corrected = correctWord(transcript, index, text)
    if (corrected !== transcript) dispatch({ type: 'setTranscript', transcript: corrected })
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
    <LineInput className="word-edit" aria-label={`Correct the word ${original}`} aria-invalid={refused && empty}
      maxLength={WORD_CHARS} value={text} selectAll={untouched} onText={onDraft} onKeyDown={onKeyDown} onBlur={onBlur} />
  )
}

interface SpeakerEditorProps {
  speaker: string | null
  /** The paragraph's words: all of one clip. */
  words: ScriptWord[]
  draft: string
  onDraft(text: string): void
  onDone(refocus: boolean): void
}

/**
 * Names a speaker: throughout this clip (the Enter key, or leaving the box), in every clip, or only in this paragraph.
 * Speakers are told apart clip by clip, so the same name in another clip may be someone else.
 */
export function SpeakerEditor({ speaker, words, draft: name, onDraft, onDone }: SpeakerEditorProps) {
  const { state, dispatch } = useProject()
  const [untouched] = useState(() => name === (speaker ?? ''))
  const [refused, setRefused] = useState(false)
  const closed = useRef(false)
  const empty = cleanText(name, NAME_CHARS) === ''

  const close = (refocus: boolean) => {
    closed.current = true
    onDone(refocus)
  }
  const apply = (transcripts: Transcript[], change: (transcript: Transcript) => Transcript, refocus: boolean) => {
    if (empty) return setRefused(true)
    for (const transcript of transcripts) {
      const changed = change(transcript)
      if (changed !== transcript) dispatch({ type: 'setTranscript', transcript: changed })
    }
    close(refocus)
  }
  const thisClip = () => state.transcripts[clipName(words[0].file) as string]
  const rename = (transcripts: Transcript[], refocus: boolean) => apply(transcripts, (t) => renameSpeaker(t, speaker, name), refocus)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    rename([thisClip()], true)
  }
  const here = () => apply([thisClip()], (t) => setSpeaker(t, words.map((w) => w.index), name), true)
  const several = Object.keys(state.transcripts).length > 1
  const verb = speaker === null ? 'Name' : 'Rename'
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) close(true)
  }
  const onBlur = (event: FocusEvent<HTMLFormElement>) => {
    // focus moving between the box and its buttons stays in the form; a window switch leaves it focused
    if (closed.current || event.currentTarget.contains(event.relatedTarget) || document.activeElement === event.target) return
    if (empty) close(false)
    else rename([thisClip()], false)
  }

  return (
    // a click between the buttons is not leaving the form
    <form className="speaker-edit" onSubmit={submit} onKeyDown={onKeyDown} onBlur={onBlur}
      onMouseDown={(event) => event.target === event.currentTarget && event.preventDefault()}>
      <LineInput aria-label="Speaker name" aria-invalid={refused && empty} maxLength={NAME_CHARS} value={name} selectAll={untouched}
        onText={onDraft} />
      <button type="submit" className="btn">{several ? `${verb} in this clip` : verb}</button>
      {several && (
        <button type="button" className="btn" onClick={() => rename(Object.values(state.transcripts), true)}>{verb} in every clip</button>
      )}
      <button type="button" className="btn" onClick={here}>Only this paragraph</button>
      <button type="button" className="btn" onClick={() => close(true)}>Cancel</button>
    </form>
  )
}
