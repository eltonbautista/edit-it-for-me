import { useEffect, useRef, useState } from 'react'
import type { ComponentProps, KeyboardEvent, ReactNode } from 'react'
import type { Suggestion, Take } from '../core/cleanup'
import { editTime, wordAt } from '../core/playback'
import type { ScriptWord } from '../core/script'
import type { Cut } from '../core/types'
import { useCutPlayer } from '../hooks/useCutPlayer'
import type { CutPlayerApi } from '../hooks/useCutPlayer'
import { useEditWords } from '../hooks/useEditWords'
import { useKeptLayer } from '../hooks/useKeptLayer'
import { useProject } from '../state/useProject'
import { AnglesPanel } from './AnglesPanel'
import { CleanupPanel } from './CleanupPanel'
import { CommandBox } from './CommandBox'
import { ConflictBanner } from './ConflictBanner'
import { ErrorBanner } from './ErrorBanner'
import { FileProblemBanner } from './FileProblemBanner'
import { GroupOpen } from './groupOpen'
import { MediaPanel } from './MediaPanel'
import { OptionsPanel } from './OptionsPanel'
import { PhonePreview } from './PhonePreview'
import type { PreviewView } from './PhonePreview'
import { PlanBox } from './PlanBox'
import { ReferenceBox } from './ReferenceBox'
import { ProjectList } from './ProjectList'
import { Rail } from './Rail'
import { RecordPanel } from './RecordPanel'
import { SaveErrorBanner } from './SaveErrorBanner'
import { ScriptView } from './ScriptView'
import { VersionMenu } from './ShortsMenu'
import { ShotList } from './ShotList'
import { StatusLine } from './StatusLine'
import { Timeline } from './Timeline'
import { Welcome } from './Welcome'

const TABS = ['Script', 'Storyboard'] as const
type Tab = (typeof TABS)[number]

/** The script with the word being said marked. It holds that word, so only the script redraws as it changes. */
function PlayingScript({ onTick, ...script }: Omit<ComponentProps<typeof ScriptView>, 'currentKey'> & { onTick: CutPlayerApi['onTick'] }) {
  const words = useEditWords()
  const [currentKey, setCurrentKey] = useState<string | null>(null)
  useEffect(() => onTick((at) => setCurrentKey(wordAt(words, at)?.key ?? null)), [onTick, words])
  return <ScriptView {...script} currentKey={currentKey} />
}

/**
 * A part of the side column that folds away. Folding only hides it, like Vue's v-show: what is half typed or ticked
 * inside stays. One with nothing to show is left out, and a problem inside marks its title (both in app.css).
 */
function Group({ title, open: first = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(first)
  return (
    <details className="group" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="group__title">{title}</summary>
      <div className="group__body">
        <GroupOpen value={open}>{children}</GroupOpen>
      </div>
    </details>
  )
}

/** One open folder and version. Its key changes with either, so nothing chosen or copied crosses over to another. */
function Project() {
  const { state } = useProject()
  const [previewClip, setPreviewClip] = useState<string | null>(null)
  const [previewView, setPreviewView] = useState<PreviewView>('edit')
  const player = useCutPlayer(state.doc.cuts)
  const seekTo = (cutIndex: number, time: number) => {
    setPreviewView('edit')
    player.seek(editTime(state.doc.cuts, state.durations, cutIndex, time))
  }
  const seekWord = (word: ScriptWord) => seekTo(word.cutIndex, word.word.start)
  const playSuggestion = ({ cutIndex, from, to }: Suggestion, take?: Take) => {
    setPreviewView('edit')
    if (take) player.playTake(take)
    else player.playAround(cutIndex, from, to)
  }
  const chooseClip = (file: string) => {
    setPreviewClip(file)
    setPreviewView('source')
  }
  const notSaved = state.saveError?.what === 'cuts' || state.layersSaveError !== null || state.conflict !== null || state.layersConflict !== null
  const clipboardRef = useRef<Cut[]>([])
  const keptLayer = useKeptLayer()
  const [chosen, setChosen] = useState<Tab | null>(null)
  // Until the person picks one: the script as soon as there is something to read in it.
  const tab = chosen ?? (Object.keys(state.transcripts).length > 0 ? 'Script' : 'Storyboard')

  const onTabKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const other: Tab = tab === 'Script' ? 'Storyboard' : 'Script'
    setChosen(other)
    event.currentTarget.querySelector<HTMLElement>(`#tab-${other}`)?.focus()
  }
  return (
    <div className="project">
      <header className="main__head">
        <h1>{state.storeName}</h1>
        <VersionMenu />
        <span className={`main__status${state.dirty || state.layersDirty || notSaved ? ' main__status--dirty' : ''}`}>
          {notSaved ? 'Not saved' : state.dirty || state.layersDirty ? 'Saving…' : 'Saved'}
        </span>
      </header>
      <div className="project__board">
        <StatusLine />
        <ConflictBanner />
        <ErrorBanner errors={state.parseErrors} />
        <SaveErrorBanner />
        <FileProblemBanner />
        <div className="tabs" role="tablist" aria-label="View" onKeyDown={onTabKey}>
          {TABS.map((name) => (
            <button key={name} id={`tab-${name}`} type="button" role="tab" className="tabs__tab" aria-selected={tab === name}
              aria-controls="tab-panel" tabIndex={tab === name ? 0 : -1} onClick={() => setChosen(name)}>
              {name}
            </button>
          ))}
        </div>
        {/* Working in a view keeps it: a transcript arriving must not swap it away mid-edit. */}
        <div id="tab-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} onFocus={() => setChosen(tab)}>
          {tab === 'Script' ? <PlayingScript onTick={player.onTick} onSeek={seekWord} clipboardRef={clipboardRef} keptLayer={keptLayer} /> : <ShotList />}
        </div>
        <Timeline playing={player.playing} onTick={player.onTick} onSeek={seekTo} />
      </div>
      <aside className="aside">
        <RecordPanel />
        <PhonePreview clip={previewClip} view={previewView} onView={setPreviewView} player={player} />
        <MediaPanel selected={previewClip} onSelect={chooseClip} />
        <Group title="Clean-up">
          <CleanupPanel onPlay={playSuggestion} />
          <OptionsPanel part="cleanup" />
        </Group>
        <Group title="Look">
          <OptionsPanel part="look" />
          {state.version === null && <ReferenceBox />}
        </Group>
        <Group title="Cameras">
          <AnglesPanel />
        </Group>
        <Group title="Sound">
          <OptionsPanel part="sound" />
        </Group>
        <Group title="Export" open>
          <OptionsPanel part="export" />
          <CommandBox />
        </Group>
        <PlanBox />
      </aside>
    </div>
  )
}

export function Shell() {
  const { state } = useProject()
  return (
    <div className="app">
      <Rail />
      <ProjectList />
      <main className="main">
        {state.phase === 'welcome' && <Welcome />}
        {state.phase === 'loading' && <p className="main__notice">Opening folder…</p>}
        {state.phase === 'ready' && <Project key={`${state.storeName}/${state.version ?? ''}`} />}
      </main>
    </div>
  )
}
