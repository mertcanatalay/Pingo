import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'"

export default defineConfig({
  main: {},
  preload: {
    build: {
      // Sandbox açıkken preload CommonJS olmak zorunda.
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } }
    }
  },
  renderer: {
    plugins: [
      react(),
      {
        // Yalnızca derlemede: geliştirme modunda hot reload satır içi script kullanır.
        name: 'pingo-csp',
        apply: 'build',
        transformIndexHtml: () => [
          { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' }
        ]
      }
    ]
  }
})
