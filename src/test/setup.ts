import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'

// jsdom has no object URLs; give tests predictable fake ones.
let objectUrlCounter = 0
URL.createObjectURL = () => `blob:test/${++objectUrlCounter}`
URL.revokeObjectURL = () => {}
