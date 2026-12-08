import { MemoryStore } from './MemoryStore'
import { runStoreContract } from './storeContract'

runStoreContract(async (files) => {
  const store = new MemoryStore({ name: 'trip', files })
  return {
    store,
    externalWrite: async (file, text) => store.externalWrite(file, text),
    tick: async () => store.tick(),
  }
})
