/** For a button that goes with its banner: the focus moves to the view's tab instead of falling to the page. */
export const focusView = (from: Element) => from.closest('.project')?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
