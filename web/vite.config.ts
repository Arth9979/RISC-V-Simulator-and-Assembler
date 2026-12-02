import { readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Every index.html is a page: the website (written by scripts/pages.mjs) and the simulator in app/.
const WEB = fileURLToPath(new URL('.', import.meta.url))
const SKIP = new Set(['node_modules', 'dist', 'src', 'public', 'scripts'])
function pages(dir: string, out: Record<string, string> = {}) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.')) pages(join(dir, e.name), out)
    else if (e.name === 'index.html') out[relative(WEB, dir).replace(/\\/g, '/') || 'home'] = join(dir, e.name)
  }
  return out
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // relative asset paths, so the build works from any sub-path (e.g. GitHub Pages)
  base: './',
  // CodeMirror and React make the simulator bundle ~580 kB (~185 kB gzipped); that is fine here
  build: { chunkSizeWarningLimit: 800, rollupOptions: { input: pages(WEB) } },
  worker: { format: 'es' },
  // the example programs live in ../examples
  server: { fs: { allow: ['..'] } },
})
