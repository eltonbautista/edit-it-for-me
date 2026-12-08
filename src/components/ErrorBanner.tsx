import type { ParseError } from '../core/types'

export function ErrorBanner({ errors }: { errors: ParseError[] }) {
  if (errors.length === 0) return null
  return (
    <div className="banner" role="alert">
      <div>
        <p>cuts.txt has lines the app can't read, so it is read-only until they are fixed (the file on disk is not touched).</p>
        <ul>
          {errors.map((error) => (
            <li key={error.line}>{`Line ${error.line}: ${error.message}`}</li>
          ))}
        </ul>
      </div>
    </div>
  )
}
