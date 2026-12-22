import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import type { Cut } from '../core/types'
import { useProject } from '../state/useProject'
import { CommandBox } from './CommandBox'
import { ConflictBanner } from './ConflictBanner'
import { ErrorBanner } from './ErrorBanner'
import { FileProblemBanner } from './FileProblemBanner'
import { MediaPanel } from './MediaPanel'
import { OptionsPanel } from './OptionsPanel'
import { PhonePreview } from './PhonePreview'
import { PlanBox } from './PlanBox'
import { ReferenceBox } from './ReferenceBox'
import { ProjectList } from './ProjectList'
import { Rail } from './Rail'
import { SaveErrorBanner } from './SaveErrorBanner'
import { ScriptView } from './ScriptView'
import { ShotList } from './ShotList'
import { StatusLine } from './StatusLine'
import { Welcome } from './Welcome'

const TABS = ['Script', 'Storyboard'] as const
type Tab = (typeof TABS)[number]

/** Until there is a player, seeking goes nowhere. */
const noPlayer = () => {}

/** One open folder. Rendered with key={storeName}, so the clip chosen for preview resets when another folder opens. */
function Project() {
  const { state } = useProject()
  const [previewClip, setPreviewClip] = useState<string | null>(null)
  const cutsUnsaved = state.saveError?.what === 'cuts'
  const clipboardRef = useRef<Cut[]>([])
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
        <span className={`main__status${state.dirty || cutsUnsaved ? ' main__status--dirty' : ''}`}>
          {cutsUnsaved ? 'Not saved' : state.dirty ? 'Saving…' : 'Saved'}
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
          {tab === 'Script' ? <ScriptView onSeek={noPlayer} currentKey={null} clipboardRef={clipboardRef} /> : <ShotList />}
        </div>
      </div>
      <aside className="aside">
        <PhonePreview key={previewClip ?? 'none'} clip={previewClip} />
        <MediaPanel selected={previewClip} onSelect={setPreviewClip} />
        <ReferenceBox />
        <OptionsPanel />
        <PlanBox />
        <CommandBox />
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
        {state.phase === 'ready' && <Project key={state.storeName} />}
      </main>
    </div>
  )
}
