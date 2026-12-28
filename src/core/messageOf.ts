/** The message of an Error or DOMException (jsdom's DOMException is not an Error), or the value as text. */
export const messageOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error)
