import { fileURLToPath, URL } from 'node:url'
import { rmSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The app is a static SPA. Relative base lets the same build work on GitHub
// Pages, a subpath, or a local preview without a rewrite rule.
export default defineConfig({
  base: './',
  server: { fs: { deny: ['.env', '.env.*', '**/.auth*', '**/*.{crt,pem}', '**/.git/**', '**/week/**', '**/dashboard/**', '**/.wrangler/**', '**/node_modules/.cache/paper-live/**'] } },
  plugins: [react(), {
    name: 'recorded-only',
    apply: 'build',
    writeBundle({dir}) {
      if (dir) rmSync(dir + '/sample-capture.json', {force:true})
    },
  }],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
