/**
 * Boxes that save on their own after a pause (the editing plan) say here how to do it now, for the provider to call
 * before another version of the edit is opened. Each resolves false when it could not save.
 */
export const beforeSwitch = new Set<() => Promise<boolean>>()

/** What another folder or version would cut short: recordings under way. While there is one, neither is opened. */
export const switchBlockers = new Set<object>()
