import { Fragment, memo } from 'react'
import { clipName } from '../core/clipName'
import type { ScriptWord } from '../core/script'
import { SpeakerEditor, WordEditor } from './ScriptEditors'

/** Removed words that can be brought back, shown before the paragraph's word number `at`. */
export interface Gap {
  at: number
  cutId: string
  count: number
  /** Left out before this cut or after it, at an end of its clip's run; absent: between it and the next cut. */
  side?: 'before' | 'after'
}

/** A title, B-roll, graphic or camera change, marked before the paragraph's word number `at`. */
export interface Chip {
  at: number
  id: string
  label: string
  what: 'Title' | 'B-roll' | 'Graphic' | 'Camera'
  /** Why the render will leave it out, such as a file that is gone; empty when it won't. */
  problem: string
  /** The render placed it, on what is said. */
  auto: boolean
}

const CHIP_CLASS = { Title: '', 'B-roll': 'chip--media', Graphic: 'chip--card', Camera: 'chip--camera' }

interface ParagraphProps {
  id: string
  speaker: string | null
  words: ScriptWord[]
  gaps: Gap[]
  chips: Chip[]
  /** The selected words, as [selFrom, selTo) within this paragraph; equal when none are. */
  selFrom: number
  selTo: number
  /** The word the cursor is before (words.length: after the last), or -1 when the cursor is elsewhere. */
  caret: number
  blocked: boolean
  /** The word being corrected, or -1. */
  editAt: number
  /** The speaker's name is being changed. */
  naming: boolean
  /** The text in this paragraph's open box; empty when it has none. */
  draft: string
  onDraft(text: string): void
  /** Closes the edit box; `refocus` gives the script the focus back. */
  onDone(refocus: boolean): void
}

function Paragraph({ id, speaker, words, gaps, chips, selFrom, selTo, caret, blocked, editAt, naming, draft, onDraft, onDone }: ParagraphProps) {
  // The restore button carries its cut in data-restore; the script handles the click, so no callbacks come down.
  const restoreButtons = (at: number) =>
    gaps
      .filter((gap) => gap.at === at)
      .map(({ cutId, count, side }) => {
        const label = `Restore ${count} removed ${count === 1 ? 'word' : 'words'}`
        return (
          <Fragment key={`${cutId}:${side}`}>
            <button type="button" dir="ltr" className="para__gap" data-restore={cutId} data-side={side} aria-label={label} title={label} disabled={blocked}>
              … {count}
            </button>{' '}
          </Fragment>
        )
      })

  // Like a restore button, a chip says which layer it is, and the script handles the click.
  const chipButtons = (at: number) =>
    chips
      .filter((chip) => chip.at === at)
      .map(({ id: layer, label, what, problem, auto }) => (
        <button key={layer} type="button" dir="auto"
          className={['chip', CHIP_CLASS[what], auto && 'chip--auto', problem && 'chip--missing'].filter(Boolean).join(' ')}
          data-layer={layer} aria-label={`${what} ${label}${problem && `, ${problem}`}${auto ? ', placed by itself' : ''}. Edit or remove`}
          title={problem ? `Left out of the render: ${problem}` : auto ? 'It came up by itself. Edit or remove' : 'Edit or remove'}>
          {label}
        </button>
      ))

  return (
    <div className="para">
      <div className="para__who">
        {naming ? (
          <SpeakerEditor speaker={speaker} words={words} draft={draft} onDraft={onDraft} onDone={onDone} />
        ) : (
          <button type="button" className={speaker === null ? 'para__name para__name--none' : 'para__name'} data-speaker={id}
            aria-label={speaker === null ? 'Name the speaker' : `Speaker ${speaker}. Rename`}>
            {speaker ?? '+ Speaker name'}
          </button>
        )}
      </div>
      <p className="para__text" dir="auto">
        {words.map(({ word, file, index }, i) => {
          const classes = ['w']
          if (i >= selFrom && i < selTo) classes.push('w--sel')
          if (i === caret) classes.push('w--caret')
          if (caret === words.length && i === words.length - 1) classes.push('w--caret-end')
          return (
            <Fragment key={i}>
              {restoreButtons(i)}
              {chipButtons(i)}
              <span className={classes.join(' ')} data-w="" data-first={i === 0 ? '' : undefined}>
                {i === editAt ? <WordEditor clip={clipName(file) as string} index={index} draft={draft} onDraft={onDraft} onDone={onDone} /> : word.text}{' '}
              </span>
            </Fragment>
          )
        })}
        {restoreButtons(words.length)}
      </p>
    </div>
  )
}

/**
 * Whether a paragraph would draw the same. Every edit makes new ScriptWord objects, and new cut ids after a split, so
 * the words are compared by the transcript words they show.
 */
function same(a: ParagraphProps, b: ParagraphProps): boolean {
  return (
    a.speaker === b.speaker && a.editAt === b.editAt && a.draft === b.draft && a.naming === b.naming && a.selFrom === b.selFrom && a.selTo === b.selTo && a.caret === b.caret && a.blocked === b.blocked &&
    a.words.length === b.words.length && a.words.every((w, i) => w.word === b.words[i].word) &&
    a.chips.length === b.chips.length && a.chips.every((c, i) => c.at === b.chips[i].at && c.id === b.chips[i].id && c.what === b.chips[i].what && c.label === b.chips[i].label && c.problem === b.chips[i].problem && c.auto === b.chips[i].auto) &&
    a.gaps.length === b.gaps.length && a.gaps.every((g, i) => g.at === b.gaps[i].at && g.cutId === b.gaps[i].cutId && g.side === b.gaps[i].side && g.count === b.gaps[i].count)
  )
}

/** memo redraws a paragraph only when `same` says so, much as Vue skips a child whose props did not change. */
export const ScriptParagraph = memo(Paragraph, same)
