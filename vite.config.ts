import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The app makes no network calls: this has the browser see to it. Only the dev server needs inline code (React's
// refresh preamble and the styles Vite adds); its reload socket is on the page's own address.
function contentSecurityPolicy(): Plugin {
  return {
    name: 'content-security-policy',
    transformIndexHtml(_html, { server }) {
      const inline = server ? " 'unsafe-inline'" : ''
      const policy = [
        "default-src 'self'", `script-src 'self'${inline}`, `style-src 'self'${inline}`,
        "img-src 'self' blob:", "media-src 'self' blob:", "font-src 'self'", "connect-src 'self'",
        "object-src 'none'", "base-uri 'none'", "form-action 'none'",
      ].join('; ')
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }]
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  // The render command needs reel.py's absolute path, which a browser could never learn on its own.
  define: {
    __REEL_SCRIPT__: JSON.stringify(fileURLToPath(new URL('./assets/script/reel.py', import.meta.url))),
  },
})
