import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, RefObject } from 'react'
import { mainCamera } from '../core/cameras'
import { joinWords } from '../core/captions'
import { clipName, durationOf, nameOf } from '../core/clipName'
import { newId } from '../core/id'
import { cardFile, cardText, drawings, isCard, saidLines } from '../core/cards'
import { chipsFor, isAngle, isMedia, isTitle, MAX_LAYERS, momentOf, place as placeLayers, shotsOf, shown as shownLayers, spotOf, TITLE_CHARS, usualSpot } from '../core/layers'
import { lookup } from '../core/lookup'
import {
  cleanText, hiddenAtEdges, hiddenBetween, insertCuts, keepComments, NAME_CHARS, paragraphs, removeWords, restoreAfter,
  restoreEdge, scriptWords, takeWords, WORD_CHARS,
} from '../core/script'
import type { ScriptWord, Transcripts } from '../core/script'
import { shortCuts } from '../core/shorts'
import type { Cut } from '../core/types'
import { mayDrop } from '../hooks/useKeptLayer'
import type { BoxLayer, KeptLayer, Writing } from '../hooks/useKeptLayer'
import { useWordSelection, wordAt } from '../hooks/useWordSelection'
import { holdsUnsaved } from '../hooks/beforeSwitch'
import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'
import { CameraEditor, CardEditor, MediaEditor, TitleEditor } from './LayerEditor'
import { ShortBox } from './ShortsMenu'
import { ScriptParagraph } from './ScriptParagraph'
import type { Chip, Gap } from './ScriptParagraph'
import { ScriptSearch } from './ScriptSearch'

type Block =
  | { key: string; file: string }
  /** `first`: where the paragraph's first word is in the whole script. */
  | { key: string; speaker: string | null; words: ScriptWord[]; first: number; gaps: Gap[] }

/** What the script shows, top to bottom: paragraphs, and a named block wherever a clip has no words to show. */
function layout(cuts: Cut[], words: ScriptWord[], transcripts: Transcripts): Block[] {
  const blocks: Block[] = []
  /** `after`: how many words of the script come before the removed ones. */
  const gaps: (Omit<Gap, 'at'> & { after: number })[] = []
  const edges = hiddenAtEdges(cuts, transcripts)
  const between = hiddenBetween(cuts, transcripts)
  const seen = new Map<string, number>()
  let done = 0
  let next = 0

  // Paragraph keys name the first word's place in its clip, not its cut, so splitting a cut doesn't remount them.
  const addParagraphs = () => {
    for (const { speaker, words: inside } of paragraphs(words.slice(done, next))) {
      const id = `${clipName(inside[0].file)}:${inside[0].index}`
      const copy = seen.get(id) ?? 0
      seen.set(id, copy + 1)
      blocks.push({ key: `${id}#${copy}`, speaker, words: inside, first: done, gaps: [] })
      done += inside.length
    }
  }

  cuts.forEach((cut, i) => {
    const name = clipName(cut.file)
    if (name === null || !lookup(transcripts, name)?.words.length) {
      addParagraphs()
      const previous = blocks.at(-1)
      // a full path has no clipName: two of those are the same clip only when written the same
      const repeated = previous && 'file' in previous && (name === null ? previous.file === cut.file : clipName(previous.file) === name)
      if (!repeated) blocks.push({ key: cut.id, file: cut.file })
    }
    const start = next
    while (words[next]?.cutIndex === i) next++
    for (const { cutIndex, side, words: hidden } of edges) {
      if (cutIndex === i) gaps.push({ after: side === 'before' ? start : next, cutId: cut.id, count: hidden.length, side })
    }
    for (const { cutIndex, words: hidden } of between) {
      if (cutIndex === i) gaps.push({ after: next, cutId: cut.id, count: hidden.length })
    }
  })
  addParagraphs()

  for (const { after, ...gap } of gaps) {
    // words left out ahead of a run go with the paragraph that follows them, any others with the one before
    const home = blocks.find((b) => {
      if (!('words' in b)) return false
      const end = b.first + b.words.length
      return gap.side === 'before' ? after >= b.first && after < end : after === 0 || (after > b.first && after <= end)
    })
    if (home && 'words' in home) home.gaps.push({ at: after - home.first, ...gap })
  }
  return blocks
}

const sameFootage = (a: Cut[], b: Cut[]) =>
  a.length === b.length && a.every((cut, i) => cut.file === b[i].file && cut.start === b[i].start && cut.end === b[i].end)

interface ScriptViewProps {
  /** Show this word in the player. */
  onSeek(word: ScriptWord): void
  /** The key of the word being spoken. */
  currentKey: string | null
  /** The footage last cut or copied. Held by the caller, so it outlives a visit to the storyboard. */
  clipboardRef: RefObject<Cut[]>
  /** The open title, B-roll or camera box, kept by the caller for the same reason. */
  keptLayer: KeptLayer
}

/** An open edit box: for a word, or for the speaker of a paragraph. */
interface Editing {
  naming: boolean
  /** The word, or the paragraph's words, as they were when the box opened. */
  words: ScriptWord[]
  /** The text in the box. Held here, as the box itself is made anew when its paragraph changes. */
  text: string
}

/**
 * The first of those words still in the script, known by when it was said and what (its speaker, for a name box), so
 * that a box never moves on to another word.
 */
function stillThere({ naming, words: opened }: Editing, words: ScriptWord[]): ScriptWord | undefined {
  for (const was of opened) {
    const same = (w: ScriptWord) =>
      w.word.start === was.word.start && w.word.end === was.word.end && clipName(w.file) === clipName(was.file) &&
      (naming ? w.word.speaker === was.word.speaker : w.word.text === was.word.text)
    const found = words.find((w) => w.key === was.key && same(w)) ?? words.find(same)
    if (found) return found
  }
}

/** What would be lost with the box: the text in it, when that is not what it opened with. */
function typedText({ naming, words, text }: Editing): string {
  const typed = cleanText(text, naming ? NAME_CHARS : WORD_CHARS)
  return typed === (naming ? words[0].word.speaker : words[0].word.text) ? '' : typed
}

/** A few of the words a title sits on, to say which footage that is. */
function quote(words: ScriptWord[]): string {
  const text = (some: ScriptWord[]) => joinWords(some.map((w) => w.word.text))
  return words.length <= 8 ? `"${text(words)}"` : `"${text(words.slice(0, 4))} … ${text(words.slice(-3))}"`
}

/** What a layer's box edits, as the box would save it. */
function boxFields(layer: BoxLayer): Record<string, unknown> {
  if (isTitle(layer)) {
    const { text, subtitle, style } = layer
    return { text: cleanText(text, TITLE_CHARS), subtitle: cleanText(subtitle ?? '', TITLE_CHARS) || null, style }
  }
  if (isAngle(layer)) return { show: layer.show }
  const where = { placement: layer.placement, spot: spotOf(layer) }
  return isCard(layer) ? { card: layer.card, ...where } : { media: layer.media, from: layer.from, ...where }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A graphic on fewer seconds of speech stays this long, to be read: as long as popups.py shows one. */
const GRAPHIC_SECONDS = 2

/**
 * The edit as a document: deleting, moving and restoring words changes which footage plays. Correcting a word or
 * naming a speaker changes only the transcript.
 */
export function ScriptView({ onSeek, currentKey, clipboardRef, keptLayer }: ScriptViewProps) {
  const { state, dispatch } = useProject()
  const { doc, transcripts, readOnly, conflict, layers, durations, settings } = state
  const cuts = doc.cuts
  const blocked = readOnly || conflict !== null

  // useMemo is Vue's computed(): worked out again only when the cuts or the transcripts change.
  const words = useMemo(() => scriptWords(cuts, transcripts), [cuts, transcripts])
  const blocks = useMemo(() => layout(cuts, words, transcripts), [cuts, words, transcripts])
  const { from, to, selected, place, handlers } = useWordSelection(words)
  const root = useRef<HTMLDivElement>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const edited = editing ? stillThere(editing, words) : undefined
  const openEditor = (naming: boolean, opened: ScriptWord[]) => {
    const text = naming ? (opened[0].word.speaker ?? '') : opened[0].word.text
    setEditing({ naming, words: opened, text })
  }
  // Both are the same function on every render (useCallback with no dependencies, like a method in Vue's setup): a
  // paragraph that is not redrawn keeps the ones it was given, and with a new pair, that whole render's script.
  const setDraft = useCallback((text: string) => setEditing((open) => open && { ...open, text }), [])
  const closeEditor = useCallback((refocus: boolean) => {
    setEditing(null)
    if (refocus) root.current?.focus({ preventScroll: true })
  }, [])

  // the layers this version draws; others stay in layers.json untouched
  const own = useMemo(
    () => shownLayers(layers, settings.popups).filter((layer): layer is BoxLayer => isTitle(layer) || isMedia(layer) || isAngle(layer)),
    [layers, settings.popups],
  )
  const chips = useMemo(() => chipsFor(own, words), [own, words])
  /** Those with no word to sit at: their words are cut out, or their clip has no transcript. */
  const unmarked = useMemo(() => {
    const marked = new Set([...chips.values()].flat())
    // one that came up by itself needs nobody to look after it when its words are cut out
    const missing = own.filter((layer) => !marked.has(layer) && layer.auto !== true)
    if (missing.length === 0) return []
    const placed = new Set(placeLayers(missing, shotsOf(cuts, durations, settings.fps), settings.fps).map((p) => p.layer))
    // a short plays a little of the footage: the layers on the rest are the other versions', not to be removed from here
    return missing.map((layer) => ({ layer, shown: placed.has(layer) })).filter(({ shown }) => shown || state.version === null)
  }, [own, chips, cuts, durations, settings.fps, state.version])

  const drawn = useMemo(() => drawings(layers), [layers])

  const layersBlocked = blocked || state.layersError !== null || state.layersConflict !== null
  const [writing, setWriting] = useState<Writing | null>(() => {
    const open = keptLayer.read()
    return open && { ...open, resumed: true }
  })
  useEffect(() => keptLayer.keep(writing), [writing, keptLayer])
  /** What had the focus when the box opened, to give it back. */
  const opener = useRef<HTMLElement | null>(null)
  const openBox = (layer: BoxLayer, isNew: boolean) => {
    if (writing?.layer.id === layer.id || !mayDrop(keptLayer.read())) return // one box, and nothing typed is dropped unasked
    opener.current = document.activeElement as HTMLElement | null
    setWriting({ layer, draft: layer, isNew })
  }
  const closeBox = () => {
    setWriting(null)
    const from = opener.current
    if (from?.isConnected && !(from as HTMLButtonElement).disabled) from.focus()
    else root.current?.focus({ preventScroll: true })
  }
  // an undo or a change on disk can take away the layer being edited: the box goes with it
  if (writing && !writing.isNew && !own.some((layer) => layer.id === writing.layer.id)) setWriting(null)

  const moment = momentOf(selected)
  // a file with more would not load again, so no more are added
  const full = layers.length >= MAX_LAYERS
  const fullId = useId()
  const addBlocked = layersBlocked || !moment || full
  const addTitle = () => {
    if (!moment) return
    const { file, start, end } = moment
    openBox({ id: newId(), file, start, end, kind: 'title', text: '', subtitle: null, style: 'lower-third' }, true)
  }
  const addBroll = () => {
    if (!moment) return
    const { file, start, end } = moment
    openBox({ id: newId(), file, start, end, kind: 'media', media: '', from: 0, placement: 'full' }, true)
  }
  const addGraphic = () => {
    if (!moment) return
    const { file, start, end } = moment
    const graphic: BoxLayer = {
      id: newId(), file, start, end: Math.max(end, start + GRAPHIC_SECONDS), kind: 'media', media: cardFile(), from: 0,
      placement: settings.popups === 'behind' ? 'behind' : 'popup',
      card: { look: 'words', lines: saidLines(selected.slice(0, moment.words).map((w) => w.word.text)) },
    }
    openBox({ ...graphic, spot: usualSpot(layers, graphic) }, true)
  }
  // cameras go by the main one's footage, which is what the edit plays
  const main = mainCamera(settings.angles)
  const elsewhere = main !== null && moment !== null && moment.file !== main
  const whyNot = useId()
  const addCameraChange = () => {
    if (!moment || main === null) return
    const { file, start, end } = moment
    openBox({ id: newId(), file, start, end, kind: 'angle', show: nameOf(settings.angles[1].file) }, true)
  }
  const editLayer = (id: string) => {
    const layer = own.find((each) => each.id === id)
    if (layer) openBox(layer, false)
  }
  const removeLayer = (id: string) => {
    dispatch({ type: 'setLayers', layers: layers.filter((layer) => layer.id !== id) })
    // its chip, its box and its row in the list all go with it
    root.current?.focus({ preventScroll: true })
  }
  const save = (saved: BoxLayer) => {
    if (writing?.isNew) dispatch({ type: 'setLayers', layers: [...layers, saved] })
    else if (writing) {
      // only what was changed in the box, on the layer as it is now: the rest may have changed on disk meanwhile
      const opened = boxFields(writing.layer)
      const changed = Object.entries(boxFields(saved)).filter(([key, value]) => !same(value, opened[key]))
      const now = own.find((layer) => layer.id === saved.id)
      if (now && changed.some(([key, value]) => !same(value, boxFields(now)[key]))) {
        const edited: BoxLayer = { ...now, ...Object.fromEntries(changed), ...(isCard(saved) && { media: cardFile() }) }
        delete edited.auto // from here on it is the user's, and popups.py leaves it alone
        dispatch({ type: 'setLayers', layers: layers.map((l) => (l.id === saved.id ? edited : l)) })
      }
    }
    closeBox()
  }
  /** The words a layer is on, as the script has them now. */
  const onWords = ({ layer }: Writing) => {
    const under = words.filter(({ file, word }) => {
      const middle = (word.start + word.end) / 2
      return clipName(file) === clipName(layer.file) && middle >= layer.start && middle < layer.end
    })
    // a copy of the footage says the same words again: once is enough
    const once = [...new Map(under.map((w) => [w.index, w])).values()]
    return once.length ? quote(once) : 'footage that is not in the script'
  }
  /** What a layer is called on its chip and in the list, and why the render would leave it out. */
  const named = (layer: BoxLayer): Omit<Chip, 'at' | 'id'> => {
    const auto = layer.auto === true
    if (isTitle(layer)) return { label: layer.text, what: 'Title', problem: '', auto }
    if (isCard(layer)) return { label: cardText(layer.card), what: 'Graphic', problem: '', auto } // the render draws its file
    const name = nameOf(isMedia(layer) ? layer.media : layer.show)
    const label = name.slice(name.lastIndexOf('/') + 1)
    if (isMedia(layer)) return { label, what: 'B-roll', problem: state.media.includes(name) ? '' : 'file missing', auto }
    const together = name === 'split' ? 'Both at once' : name === 'corner' ? 'Second one in a corner' : null
    const known = main !== null && (together !== null || settings.angles.some((angle) => nameOf(angle.file) === name))
    const problem = !known ? 'not one of the cameras' : nameOf(layer.file) !== main ? 'not on the main camera' : ''
    return { label: together ?? label, what: 'Camera', problem, auto }
  }

  // The spoken word changes several times a second, so it is marked on the element itself and nothing re-renders.
  useLayoutEffect(() => {
    const at = words.findIndex((w) => w.key === currentKey)
    const span = at < 0 ? undefined : root.current?.querySelectorAll('[data-w]')[at]
    span?.setAttribute('aria-current', 'true')
    return () => span?.removeAttribute('aria-current')
  }, [currentKey, words])

  // An outside change can take the word away from under its box. The box closes (set while rendering, as in
  // useWordSelection, so that it can't come back with the word), and then we say what was in it.
  const [lost, setLost] = useState<Editing | null>(null)
  if (editing && !edited) {
    setLost(editing)
    setEditing(null)
  }
  const toldRef = useRef<Editing | null>(null) // dispatch changes once it has run: tell each box's loss only once
  useEffect(() => {
    if (!lost || toldRef.current === lost) return
    toldRef.current = lost
    const text = typedText(lost)
    if (!text) return
    const what = lost.naming ? 'speaker you were naming' : 'word you were correcting'
    dispatch({ type: 'saveFailed', what: 'transcript', message: `"${text}" was not saved, as the ${what} is no longer in the script` })
  }, [lost, dispatch])

  // Closing the tab asks first while a box holds something not saved yet.
  useEffect(() => (editing ? holdsUnsaved(() => Boolean(typedText(editing))) : undefined), [editing])

  /** The words chosen for a new short, and the edit they were chosen in. */
  const [shortened, setShortened] = useState<{ cuts: Cut[]; on: Cut[]; words: number } | null>(null)
  const shortButton = useRef<HTMLButtonElement>(null)
  const closeShort = () => {
    setShortened(null)
    if (shortButton.current && !shortButton.current.disabled) shortButton.current.focus()
    else root.current?.focus({ preventScroll: true })
  }

  const set = (next: Cut[]) => dispatch({ type: 'edit', edit: { op: 'set', cuts: next } })

  /** `moving`: the footage is kept to be pasted, and takes its comments along. */
  const remove = (targets: ScriptWord[], at: number, moving = false) => {
    const left = removeWords(cuts, targets, transcripts)
    set(moving ? left : keepComments(cuts, left))
    place(at)
  }

  const copy = () => {
    const pieces = takeWords(cuts, selected, transcripts)
    if (pieces.length === 0) return false
    clipboardRef.current = pieces
    // The text is for pasting elsewhere; if the browser refuses, the footage is still copied for here.
    navigator.clipboard?.writeText(joinWords(selected.map((w) => w.word.text))).catch(console.error)
    return true
  }

  /** Puts the copied footage in at the cursor, or in place of the selection. */
  const paste = () => {
    const pieces = clipboardRef.current
    if (pieces.length === 0 || from < 0 || sameFootage(pieces, takeWords(cuts, selected, transcripts))) return
    const base = selected.length ? removeWords(cuts, selected, transcripts) : cuts
    try {
      const pasted = insertCuts(base, pieces, words[to] ?? null, transcripts)
      set(selected.length ? keepComments(cuts, pasted) : pasted)
    } catch (error) {
      if (error instanceof RangeError) return // the word to paste before went out with the selection
      throw error
    }
    place(from + scriptWords(pieces, transcripts).length)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return // a restore button keeps its own keys
    const key = (event.metaKey || event.ctrlKey) && !event.altKey ? `mod+${event.key.toLowerCase()}` : event.key
    if (key === 'Delete' || key === 'Backspace') {
      event.preventDefault()
      const at = selected.length || key === 'Delete' ? from : from - 1
      const targets = selected.length ? selected : words.slice(at, at + 1)
      if (!blocked && at >= 0 && targets.length) remove(targets, at)
    } else if (key === 'mod+c' || key === 'mod+x') {
      event.preventDefault()
      if (key === 'mod+x' && blocked) return
      if (selected.length && copy() && key === 'mod+x') remove(selected, from, true)
    } else if (key === 'mod+v') {
      event.preventDefault()
      if (!blocked) paste()
    } else if (key === 'Enter') {
      event.preventDefault() // or the key would be pressed again in the box that opens
      if (words[from]) {
        onSeek(words[from])
        openEditor(false, [words[from]])
      }
    } else {
      handlers.onKeyDown(event)
    }
  }

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element
    const restore = target.closest('[data-restore]')
    const speaker = target.closest('[data-speaker]')?.getAttribute('data-speaker')
    const layer = target.closest('[data-layer]')?.getAttribute('data-layer')
    if (layer) editLayer(layer)
    else if (restore) {
      const at = cuts.findIndex((cut) => cut.id === restore.getAttribute('data-restore'))
      const side = restore.getAttribute('data-side') as Gap['side'] | null
      const duration = durationOf(state.durations, cuts[at].file)
      set(side ? restoreEdge(cuts, at, side, transcripts, duration) : restoreAfter(cuts, at, transcripts))
      root.current?.focus({ preventScroll: true }) // the button that had the focus is gone
    } else if (speaker) {
      const block = blocks.find((b) => b.key === speaker)
      if (block && 'words' in block) openEditor(true, block.words)
    } else if (wordAt(event.currentTarget, target) >= 0) {
      if (!event.shiftKey && from === to && words[from]) onSeek(words[from])
    }
  }

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const word = words[wordAt(event.currentTarget, event.target)]
    if (word) openEditor(false, [word])
  }

  const count = selected.length
  const announcement = count
    ? `${count} ${count === 1 ? 'word' : 'words'} selected`
    : from < 0 ? '' : words[from] ? `Cursor before ${words[from].word.text}` : 'Cursor at the end'

  return (
    <section className="script">
      {Object.keys(transcripts).length === 0 && <p className="board__empty">Start the render command to transcribe your clips.</p>}
      {cuts.length === 0 && <p className="board__empty">No cuts yet. Ask Claude to write {versionFiles(state.version).cuts}, or add a cut in the storyboard.</p>}
      {words.length > 0 && (
        <p className="script__hint" id="script-keys">
          Click a word to jump to it, double-click or press Enter to correct it. Drag to select. Delete removes. ⌘/Ctrl with X,
          C or V moves or copies.
        </p>
      )}
      {words.length > 0 && (
        <ScriptSearch words={words} root={root}>
          <button type="button" className="btn" disabled={addBlocked} aria-describedby={full ? fullId : undefined} title="Select words first: the title shows while they play" onClick={addTitle}>
            Add title
          </button>
          <button type="button" className="btn" disabled={addBlocked} aria-describedby={full ? fullId : undefined} title="Select words first: a video or picture shows while they play" onClick={addBroll}>
            Add B-roll
          </button>
          <button type="button" className="btn" disabled={addBlocked} aria-describedby={full ? fullId : undefined} title="Select words first: a number, a list or a few words show as they are said" onClick={addGraphic}>
            Add graphic
          </button>
          <button ref={shortButton} type="button" className="btn" disabled={blocked || state.settingsError !== null || selected.length === 0}
            title="Select words first: they become a short of their own, leaving this edit as it is"
            onClick={() => setShortened({ cuts: shortCuts(cuts, selected, transcripts), on: cuts, words: selected.length })}>
            Make a short
          </button>
          {main !== null && (
            <button type="button" className="btn" disabled={addBlocked || elsewhere} aria-describedby={full ? fullId : elsewhere ? whyNot : undefined}
              title="Select words first: another camera shows while they play" onClick={addCameraChange}>
              Change camera
            </button>
          )}
        </ScriptSearch>
      )}
      {full && words.length > 0 && (
        <p className="script__hint" id={fullId}>
          There are {MAX_LAYERS} titles, B-roll and camera changes, the most a project holds. Remove one to add another.
        </p>
      )}
      {elsewhere && (
        <p className="script__hint" id={whyNot}>Camera changes go on the main camera, {main}. These words are from {moment.file}.</p>
      )}
      {shortened && <ShortBox {...shortened} onClose={closeShort} />}
      {writing && (() => {
        const box = {
          on: onWords(writing), isNew: writing.isNew, blocked: layersBlocked || (writing.isNew && full), autoFocus: !writing.resumed, onClose: closeBox,
          onRemove: () => {
            setWriting(null)
            removeLayer(writing.layer.id)
          },
        }
        const keep = (draft: BoxLayer) => keptLayer.keep({ ...writing, draft })
        const { layer, draft } = writing
        if (isTitle(layer)) {
          return <TitleEditor key={layer.id} {...box} layer={layer} draft={draft as typeof layer} onDraft={keep} onSave={save} />
        }
        if (isCard(layer)) {
          return <CardEditor key={layer.id} {...box} layer={layer} draft={draft as typeof layer} onDraft={keep} onSave={save} />
        }
        return isMedia(layer) ? (
          <MediaEditor key={layer.id} {...box} media={state.media.filter((name) => !drawn.has(name))} layer={layer} draft={draft as typeof layer}
            onDraft={keep} onSave={save} />
        ) : (
          <CameraEditor key={layer.id} {...box} angles={main === null ? [] : settings.angles} layer={layer}
            draft={draft as typeof layer} onDraft={keep} onSave={save} />
        )
      })()}
      {unmarked.length > 0 && (
        <ul className="script__unmarked" aria-label="Not in the script">
          {unmarked.map(({ layer, shown }) => {
            const { label, problem } = named(layer)
            return (
              <li key={layer.id}>
                <span>
                  <strong>{label}</strong> {shown ? 'on a clip with no words here' : 'not in the edit, so not shown'}
                  {problem && `, ${problem}`}
                </span>
                <button type="button" className="btn" aria-label={`Edit ${label}`} onClick={() => editLayer(layer.id)}>Edit</button>
                <button type="button" className="btn" aria-label={`Remove ${label}`} disabled={layersBlocked} onClick={() => removeLayer(layer.id)}>Remove</button>
              </li>
            )
          })}
        </ul>
      )}
      <div
        ref={root}
        className="script__text"
        role="application"
        aria-label="Script"
        aria-describedby={words.length > 0 ? 'script-keys' : undefined}
        tabIndex={0}
        onMouseDown={handlers.onMouseDown}
        onMouseOver={handlers.onMouseOver}
        onKeyDown={onKeyDown}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
      >
        {blocks.map((block) => {
          if ('file' in block) {
            return <div key={block.key} className="script__clip">{block.file} <span>no transcript</span></div>
          }
          const length = block.words.length
          const local = (at: number) => Math.min(Math.max(at - block.first, 0), length)
          // the cursor between two paragraphs belongs to the second; only the very end belongs to the last
          const here = from === to && from >= block.first && (from < block.first + length || from === words.length)
          return (
            <ScriptParagraph
              key={block.key}
              id={block.key}
              editAt={editing && !editing.naming ? block.words.findIndex((w) => w.key === edited?.key) : -1}
              naming={editing !== null && editing.naming && block.words.some((w) => w.key === edited?.key)}
              draft={editing && block.words.some((w) => w.key === edited?.key) ? editing.text : ''}
              onDraft={setDraft}
              onDone={closeEditor}
              speaker={block.speaker}
              words={block.words}
              gaps={block.gaps}
              chips={block.words.flatMap((_, i) => (chips.get(block.first + i) ?? []).map((layer) => ({ at: i, id: layer.id, ...named(layer) })))}
              selFrom={local(from)}
              selTo={local(to)}
              caret={here ? from - block.first : -1}
              blocked={blocked}
            />
          )
        })}
      </div>
      <p className="visually-hidden" aria-live="polite">{announcement}</p>
    </section>
  )
}
