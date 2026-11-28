import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The phone's page: mobile/ui, built into mobile/dist, which tauri.conf.json bundles into the app.
export default defineConfig({
  root: resolve(import.meta.dirname, 'ui'),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    // Keep fonts/images as files: the CSP doesn't allow data: fonts.
    assetsInlineLimit: 0
  }
})
