import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {},
  preload: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'plugin-host': resolve('src/preload/plugin-host.ts'),
          crash: resolve('src/preload/crash.ts')
        },
        // Sandboxed preloads must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    plugins: [react()],
    build: {
      // Keep fonts/images as files: the CSP doesn't allow data: URLs.
      assetsInlineLimit: 0,
      rollupOptions: {
        input: {
          index: resolve('src/renderer/index.html'),
          'plugin-host': resolve('src/renderer/plugin-host.html'),
          crash: resolve('src/renderer/crash.html')
        }
      }
    }
  }
})
