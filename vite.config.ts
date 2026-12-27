import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // The render command needs reel_maker.py's absolute path, which a browser could never learn on its own.
  define: {
    __REEL_SCRIPT__: JSON.stringify(fileURLToPath(new URL('./assets/script/reel_maker.py', import.meta.url))),
  },
})
