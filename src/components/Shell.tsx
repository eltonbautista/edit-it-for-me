import { useProject } from '../state/useProject'
import { ConflictBanner } from './ConflictBanner'
import { ErrorBanner } from './ErrorBanner'
import { ProjectList } from './ProjectList'
import { Rail } from './Rail'
import { ShotList } from './ShotList'
import { Welcome } from './Welcome'

export function Shell() {
  const { state } = useProject()
  return (
    <div className="app">
      <Rail />
      <ProjectList />
      <main className="main">
        {state.phase === 'welcome' && <Welcome />}
        {state.phase === 'loading' && <p className="main__notice">Opening folder…</p>}
        {state.phase === 'ready' && (
          <>
            <header className="main__head">
              <h1>{state.storeName}</h1>
              <span className={`main__status${state.dirty ? ' main__status--dirty' : ''}`}>{state.dirty ? 'Saving…' : 'Saved'}</span>
            </header>
            <ConflictBanner />
            <ErrorBanner errors={state.parseErrors} />
            <ShotList />
          </>
        )}
      </main>
    </div>
  )
}
