import { useEffect, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { TITLE_CHARS } from '../core/layers'
import { cleanText } from '../core/script'
import type { TitleLayer } from '../core/types'

interface LayerEditorProps {
  /** The title as the box opens; a new one has no text yet. */
  layer: TitleLayer
  isNew: boolean
  /** What it sits on, said under the heading. */
  on: string
  /** Layers can't be changed just now (layers.json is unreadable or in conflict). */
  blocked: boolean
  onSave(layer: TitleLayer): void
  onRemove(): void
  onClose(): void
}

/** The form a title is written in. It holds a draft of its own; the caller gives it a `key` for each title. */
export function LayerEditor({ layer, isNew, on, blocked, onSave, onRemove, onClose }: LayerEditorProps) {
  const [text, setText] = useState(layer.text)
  const [subtitle, setSubtitle] = useState(layer.subtitle ?? '')
  const [style, setStyle] = useState(layer.style)
  const [refused, setRefused] = useState(false)
  const empty = cleanText(text, TITLE_CHARS) === ''
  const changed = text !== layer.text || subtitle !== (layer.subtitle ?? '') || style !== layer.style

  useEffect(() => {
    if (!changed) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changed])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (empty) return setRefused(true)
    onSave({ ...layer, text: cleanText(text, TITLE_CHARS), subtitle: cleanText(subtitle, TITLE_CHARS) || null, style })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose()
  }
  const name = isNew ? 'Add title' : 'Edit title'

  return (
    <form className="layer-edit" aria-label={name} onSubmit={submit} onKeyDown={onKeyDown}>
      <p className="layer-edit__on">
        <strong>{name}</strong> on {on}
      </p>
      <label>
        Title
        <input type="text" autoFocus maxLength={TITLE_CHARS} value={text} aria-invalid={refused && empty}
          onChange={(event) => setText(event.target.value)} />
      </label>
      <label>
        Second line
        <input type="text" maxLength={TITLE_CHARS} value={subtitle} placeholder="optional, e.g. their job"
          onChange={(event) => setSubtitle(event.target.value)} />
      </label>
      <label>
        Style
        <select value={style} onChange={(event) => setStyle(event.target.value as TitleLayer['style'])}>
          <option value="lower-third">Lower third</option>
          <option value="headline">Headline</option>
        </select>
      </label>
      <div className="layer-edit__actions">
        <button type="submit" className="btn btn--primary" disabled={blocked}>Save title</button>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        {!isNew && <button type="button" className="btn" disabled={blocked} onClick={onRemove}>Remove title</button>}
      </div>
    </form>
  )
}
