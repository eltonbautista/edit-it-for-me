import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    define: { __REEL_SCRIPT__: JSON.stringify('') }, // tests must not depend on where the repo is checked out
    test: {
      environment: 'jsdom',
      setupFiles: ['src/test/setup.ts'],
      globals: true,
    },
  }),
)
