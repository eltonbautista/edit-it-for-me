import { Fragment, memo } from 'react'
import type { ScriptWord } from '../core/script'

/** Removed words that can be brought back, shown before the paragraph's word number `at`. */
export interface Gap {
  at: number
  /** The cut they were left out after. */
  cutId: string
  count: number
}

export interface ParagraphProps {
  speaker: string | null
  words: ScriptWord[]
  gaps: Gap[]
  /** The selected words, as [selFrom, selTo) within this paragraph; equal when none are. */
  selFrom: number
  selTo: number
  /** The word the cursor is before (words.length: after the last), or -1 when the cursor is elsewhere. */
  caret: number
  blocked: boolean
}

function Paragraph({ speaker, words, gaps, selFrom, selTo, caret, blocked }: ParagraphProps) {
  // The restore button carries its cut in data-restore; the script handles the click, so no callbacks come down.
  const restoreButtons = (at: number) =>
    gaps
      .filter((gap) => gap.at === at)
      .map(({ cutId, count }) => {
        const label = `Restore ${count} removed ${count === 1 ? 'word' : 'words'}`
        return (
          <Fragment key={cutId}>
            <button type="button" className="para__gap" data-restore={cutId} aria-label={label} title={label} disabled={blocked}>
              … {count}
            </button>{' '}
          </Fragment>
        )
      })

  return (
    <div className="para">
      {speaker !== null && <div className="para__who">{speaker}</div>}
      <p className="para__text">
        {words.map(({ word }, i) => {
          const classes = ['w']
          if (i >= selFrom && i < selTo) classes.push('w--sel')
          if (i === caret) classes.push('w--caret')
          if (caret === words.length && i === words.length - 1) classes.push('w--caret-end')
          return (
            <Fragment key={i}>
              {restoreButtons(i)}
              <span className={classes.join(' ')} data-w="" data-first={i === 0 ? '' : undefined}>
                {word.text}{' '}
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
    a.speaker === b.speaker && a.selFrom === b.selFrom && a.selTo === b.selTo && a.caret === b.caret && a.blocked === b.blocked &&
    a.words.length === b.words.length && a.words.every((w, i) => w.word === b.words[i].word) &&
    a.gaps.length === b.gaps.length && a.gaps.every((g, i) => g.at === b.gaps[i].at && g.cutId === b.gaps[i].cutId && g.count === b.gaps[i].count)
  )
}

/** memo redraws a paragraph only when `same` says so, much as Vue skips a child whose props did not change. */
export const ScriptParagraph = memo(Paragraph, same)
