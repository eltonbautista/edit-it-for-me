import { newId } from './id'

it('newId returns unique non-empty strings', () => {
  const ids = new Set(Array.from({ length: 100 }, () => newId()))
  expect(ids.size).toBe(100)
  for (const id of ids) expect(id).not.toBe('')
})
