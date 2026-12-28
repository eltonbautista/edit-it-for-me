import { ErrorBoundary } from './components/ErrorBoundary'
import { Shell } from './components/Shell'
import { ProjectProvider } from './state/ProjectProvider'

export default function App() {
  return (
    <ProjectProvider>
      <ErrorBoundary>
        <Shell />
      </ErrorBoundary>
    </ProjectProvider>
  )
}
