import type { ParseError } from '../core/types'
import { useProject } from '../state/useProject'
import { versionFiles } from '../store/ProjectStore'

export function ErrorBanner({ errors }: { errors: ParseError[] }) {
  const file = versionFiles(useProject().state.version).cuts
  if (errors.length === 0) return null
  return (
    <div className="banner" role="alert">
      <div>
        <p>{file} has lines the app can't read, so it is read-only until they are fixed (the file on disk is not touched).</p>
        <ul>
          {errors.map((error) => (
            <li key={error.line}>{`Line ${error.line}: ${error.message}`}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}
