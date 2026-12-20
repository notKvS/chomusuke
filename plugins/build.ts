// Bundles every plugin in plugins/src/*.ts into one standalone ES module each, in plugins/dist/.
// The app embeds these (src/core/plugin-host/bundled.ts); third-party repositories publish the same kind of file.
// Run with: npm run build:plugins
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { build, transformWithEsbuild } from 'vite'

const root = import.meta.dirname
const sources = readdirSync(path.join(root, 'src')).filter(file => file.endsWith('.ts') && file !== 'sdk.ts')

for (const file of sources) {
  const name = file.replace(/\.ts$/, '')
  // One build per plugin so shared helpers are inlined: the sandbox loads exactly one file.
  await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      outDir: path.join(root, 'dist'),
      emptyOutDir: false,
      minify: true,
      target: 'es2022',
      lib: { entry: path.join(root, 'src', file), formats: ['es'], fileName: () => `${name}.js` },
      rollupOptions: { output: { inlineDynamicImports: true } }
    },
    plugins: [
      {
        // Vite leaves whitespace alone in an ES library build; plugins that bundle a library (youtube-music) are big.
        name: 'minify-whitespace',
        renderChunk: async (code, chunk) =>
          (await transformWithEsbuild(code, chunk.fileName, { minifyWhitespace: true })).code
      }
    ]
  })
  console.log(`built plugins/dist/${name}.js`)
}
