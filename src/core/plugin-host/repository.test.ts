import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { installedPlatform, installPlatform } from '../platform.ts'
import { SettingsError } from '../providers/settings.ts'
import { downloadRepository, pluginKind } from './repository.ts'

const previous = installedPlatform()
afterEach(() => {
  if (previous) installPlatform(previous)
})

const manifest = (id: string, type: string, code: string) => ({
  manifestVersion: 1,
  type,
  id,
  name: id,
  version: '1.0.0',
  code,
  hosts: ['api.example'],
  categories: [{ id: 'songs', name: 'Songs' }]
})

/** A platform whose fetch answers from a table of URL → body (or status), recording what was asked. */
function fakeFetch(answers: Record<string, string | number>): string[] {
  const asked: string[] = []
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input)
    asked.push(url)
    const answer = answers[url]
    if (answer === undefined) return new Response('', { status: 404 })
    return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer)
  }) as typeof fetch
  installPlatform({ files: {} as never, logger: () => ({}) as never, fetch: fetcher })
  return asked
}

test('downloads the manifest and the code of each plugin of the asked kind', async () => {
  const repo = 'https://repo.example/index.json'
  const asked = fakeFetch({
    [repo]: JSON.stringify([
      manifest('one', 'torrent', 'https://repo.example/one.js'),
      manifest('top', 'chart', 'https://repo.example/top.js')
    ]),
    'https://repo.example/one.js': 'code-one',
    'https://repo.example/top.js': 'code-top'
  })
  const { url, installs } = await downloadRepository(repo, 'provider')
  assert.equal(url, repo)
  assert.deepEqual(
    installs.map(i => [i.manifest.id, i.code]),
    [['one', 'code-one']]
  )
  assert.ok(asked.includes('https://repo.example/top.js'))
  const charts = await downloadRepository(repo, 'chart')
  assert.deepEqual(
    charts.installs.map(i => [i.manifest.id, i.code]),
    [['top', 'code-top']]
  )
})

test('plain http only for a repository on the local network, and only its own origin', async () => {
  const repo = 'http://192.168.1.5:8080/index.json'
  fakeFetch({
    [repo]: JSON.stringify([manifest('one', 'torrent', 'http://192.168.1.5:8080/one.js')]),
    'http://192.168.1.5:8080/one.js': 'code-one'
  })
  const { installs } = await downloadRepository(repo, 'provider')
  assert.equal(installs[0]?.code, 'code-one')

  // A public host can't be reached over plain http at all.
  await assert.rejects(downloadRepository('http://repo.example/index.json', 'provider'), SettingsError)

  // The code may not come from another origin over plain http.
  fakeFetch({
    [repo]: JSON.stringify([manifest('one', 'torrent', 'http://192.168.1.6:8080/one.js')]),
    'http://192.168.1.6:8080/one.js': 'code-one'
  })
  await assert.rejects(downloadRepository(repo, 'provider'), SettingsError)
})

test('a failed download becomes a SettingsError naming the HTTP status', async () => {
  fakeFetch({})
  await assert.rejects(
    downloadRepository('https://repo.example/index.json', 'provider'),
    (err: unknown) => err instanceof SettingsError && err.message === 'Couldn’t download the repository (HTTP 404).'
  )
})

test('an unknown plugin kind is refused', () => {
  assert.equal(pluginKind('provider'), 'provider')
  assert.equal(pluginKind('chart'), 'chart')
  assert.throws(
    () => pluginKind('x'),
    (err: unknown) => err instanceof SettingsError && err.message === 'Unknown plugin type.'
  )
})
