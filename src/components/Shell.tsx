import { useState } from 'react'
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
import { ShotList } from './ShotList'
import { StatusLine } from './StatusLine'
import { Welcome } from './Welcome'

/** One open folder. Rendered with key={storeName}, so the clip chosen for preview resets when another folder opens. */
function Project() {
  const { state } = useProject()
  const [previewClip, setPreviewClip] = useState<string | null>(null)
  const cutsUnsaved = state.saveError?.what === 'cuts'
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
        <ShotList />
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
