import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // relative asset paths, so the build works from any sub-path (e.g. GitHub Pages)
  base: './',
  // CodeMirror and React make the main bundle ~580 kB (~185 kB gzipped); that is fine here
  build: { chunkSizeWarningLimit: 800 },
  worker: { format: 'es' },
  // the example programs live in ../examples
  server: { fs: { allow: ['..'] } },
})
