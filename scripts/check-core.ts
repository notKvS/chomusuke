// Builds every file in src/core for a browser, as the phone's webview will run them. A Node-only import (node:fs,
// electron, webtorrent...) fails here even if lint and typecheck were bypassed.
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { build, type Plugin } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const core = path.join(root, 'src', 'core')
const entries = readdirSync(core, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map(file => path.join(core, file))

// Vite's `?raw` imports (the bundled plugins): the file's contents as a string.
const rawText: Plugin = {
  name: 'raw-text',
  setup(b) {
    b.onResolve({ filter: /\?raw$/ }, args => ({
      path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')),
      namespace: 'raw'
    }))
    b.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({
      contents: readFileSync(args.path, 'utf8'),
      loader: 'text'
    }))
  }
}

try {
  await build({
    entryPoints: entries,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    outdir: 'out',
    plugins: [rawText],
    alias: { path: path.join(core, 'shims', 'path.ts') },
    logLevel: 'error'
  })
  console.log(`core is browser-safe (${entries.length} files)`)
} catch {
  process.exit(1)
}
