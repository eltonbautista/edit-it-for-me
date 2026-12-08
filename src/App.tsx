import { Shell } from './components/Shell'
import { ProjectProvider } from './state/ProjectProvider'

export default function App() {
  return (
    <ProjectProvider>
      <Shell />
    </ProjectProvider>
  )
}
