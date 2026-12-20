// Runs the daily plugin check (see plugin-check/run.ts) against the built plugins in plugins/dist, prints one line
// per step and writes plugin-check.json. Exits 1 when any step failed.
// `--file-issues <file>` runs no plugin: it reads that file and opens, updates and closes the plugin-check issues with
// GITHUB_TOKEN and GITHUB_REPOSITORY. The workflow runs the two as separate steps so plugin code never runs with the
// token in its environment.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseRepository } from '../src/core/plugin-host/manifest.ts'
import { applyIssues, listOpenIssues, planIssues } from './plugin-check/issues.ts'
import { runChecks, type StepResult } from './plugin-check/run.ts'

const root = path.resolve(import.meta.dirname, '..')
const manifests = parseRepository(
  JSON.parse(readFileSync(path.join(root, 'plugins', 'index.json'), 'utf8')),
  'https://bundled.chomusuke.invalid/plugins/index.json'
)

const fileIssues = process.argv.indexOf('--file-issues')
if (fileIssues === -1) {
  const results = await runChecks(manifests, {
    load: async manifest => {
      const file = new URL(manifest.codeUrl).pathname.split('/').pop() ?? ''
      return (await import(pathToFileURL(path.join(root, 'plugins', 'dist', file)).href)).default
    },
    onResults: steps => {
      for (const r of steps)
        console.log(`${r.kind.padEnd(4)} ${r.plugin} / ${r.step} (${r.ms} ms) ${r.detail}`.trimEnd())
    }
  })
  writeFileSync(path.join(root, 'plugin-check.json'), `${JSON.stringify(results, null, 2)}\n`)

  const failed = results.filter(r => r.kind === 'fail')
  console.log(`\n${results.length} steps, ${failed.length} failed`)
  // A plugin that timed out may still hold a socket or timer open.
  process.exit(failed.length > 0 ? 1 : 0)
}

const results = JSON.parse(readFileSync(process.argv[fileIssues + 1], 'utf8')) as StepResult[]
const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_SERVER_URL: server, GITHUB_RUN_ID: run } = process.env
if (token && repo) {
  const names = Object.fromEntries(manifests.map(m => [m.id, m.name]))
  const runUrl = `${server ?? 'https://github.com'}/${repo}/actions/runs/${run ?? ''}`
  const actions = planIssues(results, await listOpenIssues(repo, token), names, runUrl)
  await applyIssues(actions, repo, token)
  console.log(`${actions.length} issue changes`)
} else {
  console.log('No GITHUB_TOKEN and GITHUB_REPOSITORY: leaving the issues alone.')
}
