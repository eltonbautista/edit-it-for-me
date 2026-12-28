import type { Recent } from '../store/recents'

/** One row: the folder's own button, and a smaller one that takes it off the list. */
export function RecentFolder({ recent, className, onOpen, onRemove }: {
  recent: Recent
  className: string
  onOpen: (recent: Recent) => void
  onRemove: (recent: Recent) => void
}) {
  const label = `Remove ${recent.name} from recent folders (nothing in it is deleted)`
  return (
    <div className="recent">
      <button type="button" className={className} onClick={() => onOpen(recent)}>{recent.name}</button>
      <button type="button" className="recent__remove" aria-label={label} title={label} onClick={() => onRemove(recent)}>×</button>
    </div>
  )
}
