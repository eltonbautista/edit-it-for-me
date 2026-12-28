import { useEffect, useState } from 'react'
import type { InputHTMLAttributes, KeyboardEvent } from 'react'
import { holdsUnsaved } from '../hooks/beforeSwitch'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  /** The saved value. The box shows it, and follows it, until something is typed. */
  value: string
  /** Saves what was typed. Gives back what is wrong with it when it is better kept on screen than thrown away. */
  onCommit: (text: string) => string | null | void
  /** What is wrong with the saved value. */
  problem?: string | null
}

/**
 * A text box that keeps a private draft and saves it on Enter or on leaving, only when it was changed; Escape puts the
 * saved value back. A value changed from outside never replaces what is being typed, and an untouched box never
 * writes. Closing the tab asks first while the draft is not saved. (In Vue: a local ref that is null until the input fires, with the template showing `draft ?? modelValue`.)
 */
export function DraftBox({ value, onCommit, problem: saved = null, ...input }: Props) {
  /** `from` is the value typing started on: typing that ends up there again is no change. */
  const [draft, setDraft] = useState<{ text: string; from: string; problem: string | null } | null>(null)
  const problem = draft ? draft.problem : saved
  const unsaved = draft !== null && draft.text !== draft.from && draft.text !== value
  useEffect(() => (unsaved ? holdsUnsaved(() => true) : undefined), [unsaved])

  const commit = () => {
    if (!draft) return
    const wrong = draft.text === draft.from ? null : onCommit(draft.text)
    setDraft(wrong ? { ...draft, problem: wrong } : null)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
    event.preventDefault()
    if (event.key === 'Enter') commit()
    else setDraft(null)
  }

  return (
    <>
      <input
        {...input}
        value={draft?.text ?? value}
        aria-invalid={problem !== null}
        onChange={(event) => setDraft({ text: event.target.value, from: draft?.from ?? value, problem: null })}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      {problem !== null && <span className="opt__problem" role="alert">{problem}</span>}
    </>
  )
}
