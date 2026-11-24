// Builds every file in src/core for a browser, as the phone's webview will run them. A Node-only import (node:fs,
// electron, webtorrent...) fails here even if lint and typecheck were bypassed.
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const core = path.join(root, 'src', 'core')
const entries = readdirSync(core, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .map(file => path.join(core, file))

try {
  await build({
    entryPoints: entries,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    outdir: 'out',
    alias: { path: path.join(core, 'shims', 'path.ts') },
    logLevel: 'error'
  })
  console.log(`core is browser-safe (${entries.length} files)`)
} catch {
  process.exit(1)
}
