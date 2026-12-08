import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'

// Remembered command-box paths must not leak from one test into the next.
afterEach(() => localStorage.clear())

// jsdom has no object URLs; give tests predictable fake ones.
let objectUrlCounter = 0
URL.createObjectURL = () => `blob:test/${++objectUrlCounter}`
URL.revokeObjectURL = () => {}
