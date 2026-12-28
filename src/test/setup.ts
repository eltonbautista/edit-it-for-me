import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'

// Remembered command-box paths must not leak from one test into the next.
afterEach(() => localStorage.clear())

// jsdom has no object URLs; give tests predictable fake ones.
let objectUrlCounter = 0
URL.createObjectURL = () => `blob:test/${++objectUrlCounter}`
URL.revokeObjectURL = () => {}

// jsdom can't play media: give the player elements that accept what it asks.
HTMLMediaElement.prototype.play = () => Promise.resolve()
HTMLMediaElement.prototype.pause = () => {}
HTMLMediaElement.prototype.load = () => {}

// jsdom draws nothing: the timeline's canvas has no context to draw on.
HTMLCanvasElement.prototype.getContext = () => null
