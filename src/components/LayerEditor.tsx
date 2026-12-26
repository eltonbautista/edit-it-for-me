import { useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'
import { clipName, nameOf } from '../core/clipName'
import { isPicture, TITLE_CHARS } from '../core/layers'
import { cleanText } from '../core/script'
import type { AngleLayer, CameraAngle, MediaLayer, TitleLayer } from '../core/types'
import { useProject } from '../state/useProject'

/** What the title box, the B-roll box and the camera box are given. */
interface BoxProps<L> {
  /** The layer as the box opens; a new title has no text yet, and new B-roll no file. */
  layer: L
  /** What the box holds as it appears. */
  draft: L
  isNew: boolean
  /** What it sits on, said under the heading. */
  on: string
  /** Layers can't be changed just now (layers.json is unreadable or in conflict). */
  blocked: boolean
  autoFocus: boolean
  /** Tells the caller what is in the box, as it is typed. */
  onDraft(draft: L): void
  onSave(layer: L): void
  onRemove(): void
  onClose(): void
}

/** The box's own copy of what is in it, told to the caller too. */
function useDraft<L>(opened: L, onDraft: (draft: L) => void) {
  const [draft, setDraft] = useState(opened)
  const change = (part: Partial<L>) => {
    const next = { ...draft, ...part }
    setDraft(next)
    onDraft(next)
  }
  return [draft, change] as const
}

/** The frame the boxes share: what it sits on, the fields, and Save, Cancel and Remove. Escape closes it. */
function Box({ what, isNew, on, blocked, onSubmit, onClose, onRemove, children }: {
  what: string
  isNew: boolean
  on: string
  blocked: boolean
  onSubmit(): void
  onClose(): void
  onRemove(): void
  children: ReactNode
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onSubmit()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose()
  }
  const name = `${isNew ? 'Add' : 'Edit'} ${what}`
  const { version, shorts } = useProject().state
  const versions = version !== null || shorts.length > 0

  return (
    <form className="layer-edit" aria-label={name} onSubmit={submit} onKeyDown={onKeyDown}>
      <p className="layer-edit__on">
        <strong>{name}</strong> on {on}
      </p>
      {versions && (
        <p className="layer-edit__on">This {what} belongs to the footage: it shows in every version that has these words.</p>
      )}
      {children}
      <div className="layer-edit__actions">
        <button type="submit" className="btn btn--primary" disabled={blocked}>Save {what}</button>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        {!isNew && <button type="button" className="btn" disabled={blocked} onClick={onRemove}>Remove {what}</button>}
      </div>
    </form>
  )
}

/** The form a title is written in. The caller keeps a copy of what is in it and gives it a `key` for each title. */
export function TitleEditor({ layer, draft: opened, autoFocus, onDraft, onSave, ...box }: BoxProps<TitleLayer>) {
  const [draft, change] = useDraft(opened, onDraft)
  const { text, style } = draft
  const subtitle = draft.subtitle ?? ''
  const [refused, setRefused] = useState(false)
  const empty = cleanText(text, TITLE_CHARS) === ''

  const save = () => {
    if (empty) return setRefused(true)
    onSave({ ...layer, text: cleanText(text, TITLE_CHARS), subtitle: cleanText(subtitle, TITLE_CHARS) || null, style })
  }

  return (
    <Box what="title" {...box} onSubmit={save}>
      <label>
        Title
        <input type="text" autoFocus={autoFocus} maxLength={TITLE_CHARS} value={text} aria-invalid={refused && empty}
          onChange={(event) => change({ text: event.target.value })} />
      </label>
      <label>
        Second line
        <input type="text" maxLength={TITLE_CHARS} value={subtitle} placeholder="optional, e.g. their job"
          onChange={(event) => change({ subtitle: event.target.value })} />
      </label>
      <label>
        Style
        <select value={style} onChange={(event) => change({ style: event.target.value as TitleLayer['style'] })}>
          <option value="lower-third">Lower third</option>
          <option value="headline">Headline</option>
        </select>
      </label>
    </Box>
  )
}

/** The form B-roll is chosen in, from the videos and pictures in the folder. */
export function MediaEditor({ layer, draft: opened, media, autoFocus, onDraft, onSave, ...box }: BoxProps<MediaLayer> & { media: string[] }) {
  const [draft, change] = useDraft(opened, onDraft)
  const chosen = draft.media
  // the file it names, however layers.json wrote it
  const name = chosen && (clipName(chosen) ?? chosen)
  const there = media.includes(name)
  const [from, setFrom] = useState(String(draft.from))
  const [refused, setRefused] = useState(false)

  const save = () => {
    if (!chosen) return setRefused(true)
    onSave({ ...layer, media: chosen, from: draft.from, placement: draft.placement })
  }

  return (
    <Box what="B-roll" {...box} onSubmit={save}>
      {media.length === 0 && !chosen ? (
        <p className="layer-edit__none">Put a video or picture in the folder first, then pick it here.</p>
      ) : (
        <label className="layer-edit__files">
          File
          <select size={6} autoFocus={autoFocus} value={there ? name : chosen} aria-invalid={refused && !chosen}
            onChange={(event) => change({ media: event.target.value })}>
            {chosen && !there && <option value={chosen}>{name} (missing)</option>}
            {media.map((file) => <option key={file} value={file}>{file}</option>)}
          </select>
        </label>
      )}
      <label>
        Placement
        <select value={draft.placement} onChange={(event) => change({ placement: event.target.value as MediaLayer['placement'] })}>
          <option value="full">Full frame</option>
          <option value="corner">Corner</option>
        </select>
      </label>
      {chosen && !isPicture(chosen) && (
        <label>
          Start at (seconds in)
          <input type="number" min={0} step="any" value={from}
            onChange={(event) => {
              setFrom(event.target.value)
              change({ from: Math.max(0, Number(event.target.value) || 0) })
            }} />
        </label>
      )}
    </Box>
  )
}

/** The form a change of camera is chosen in: one of the cameras, or two of them together. */
export function CameraEditor({ layer, draft: opened, angles, autoFocus, onDraft, onSave, ...box }: BoxProps<AngleLayer> & { angles: CameraAngle[] }) {
  const [draft, change] = useDraft(opened, onDraft)
  const chosen = draft.show
  const together = angles.length > 1 ? [['split', 'Both at once'], ['corner', 'Second one in a corner']] : []
  const choices = [
    ...angles.map(({ file, speaker }) => [nameOf(file), speaker ? `${nameOf(file)} (${speaker})` : nameOf(file)]),
    ...together,
  ]
  // the camera it names, however layers.json wrote it
  const name = nameOf(chosen)
  const there = choices.some(([value]) => value === name)

  return (
    <Box what="camera change" {...box} onSubmit={() => onSave({ ...layer, show: chosen })}>
      <label>
        Show
        <select autoFocus={autoFocus} value={there ? name : chosen} onChange={(event) => change({ show: event.target.value })}>
          {!there && <option value={chosen}>{name} (not one of the cameras)</option>}
          {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <p className="layer-edit__none">Camera changes show after rendering.</p>
    </Box>
  )
}
