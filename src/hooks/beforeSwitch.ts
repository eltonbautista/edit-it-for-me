/**
 * Boxes that save on their own after a pause (the editing plan) say here how to do it now, for the provider to call
 * before another version of the edit, or another folder, is opened. Each resolves false when it could not save.
 */
export const beforeSwitch = new Set<() => Promise<boolean>>()

/** What another folder or version would cut short: recordings under way. While there is one, neither is opened. */
export const switchBlockers = new Set<object>()

/** Everything that may hold work not on disk, each saying whether it does now. */
const holders = new Set<() => boolean>()
const warn = (event: BeforeUnloadEvent) => {
  if ([...holders].some((unsaved) => unsaved())) event.preventDefault()
}

/** While this stands, closing the tab asks first whenever `unsaved` says yes. Gives the way to take it back. */
export function holdsUnsaved(unsaved: () => boolean): () => void {
  holders.add(unsaved)
  window.addEventListener('beforeunload', warn) // adding the same listener twice adds it once
  return () => {
    holders.delete(unsaved)
    if (holders.size === 0) window.removeEventListener('beforeunload', warn)
  }
}
