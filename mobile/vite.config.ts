import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The phone's page: mobile/ui, built into mobile/dist, which tauri.conf.json bundles into the app.
// The root in the disk's own case: from a lowercase `c:` working directory, Rollup would otherwise bundle a module
// reached under both spellings twice (and core's platform copy that never gets installPlatform() breaks startup).
export default defineConfig({
  root: resolve(realpathSync.native(import.meta.dirname), 'ui'),
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    // Keep fonts/images as files: the CSP doesn't allow data: fonts.
    assetsInlineLimit: 0
  }
})
