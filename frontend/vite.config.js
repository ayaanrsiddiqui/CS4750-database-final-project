import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Build into backend/ so `gcloud app deploy` from that folder ships the frontend too.
  build: { outDir: '../backend/public', emptyOutDir: true },
  server: {
    proxy: { '/api': 'http://localhost:3000' },
  },
})
