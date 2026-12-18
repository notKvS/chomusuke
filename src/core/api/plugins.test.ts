import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { installNodePlatform } from '../../main/platform.ts'
import { installedPlatform, installPlatform } from '../platform.ts'
import { PluginError, parseRepository } from '../plugin-host/manifest.ts'
import type { PluginRuntime } from '../plugin-host/provider.ts'
import { ProviderSettingsStore, type SecretBox } from '../providers/settings.ts'
import { createPluginsApi } from './plugins.ts'

installNodePlatform()
const nodePlatform = installedPlatform()

const box: SecretBox = {
  available: () => true,
  encrypt: plain => `enc:${Buffer.from(plain).toString('base64')}`,
  decrypt: cipher => Buffer.from(cipher.replace(/^enc:/, ''), 'base64').toString()
}

const repoUrl = 'https://repo.example/index.json'
const [jamendo] = parseRepository(
  [
    {
      manifestVersion: 1,
      type: 'stream',
      id: 'jamendo',
      name: 'Jamendo',
      version: '1.0.0',
      code: 'https://repo.example/jamendo.js',
      hosts: ['api.jamendo.example']
    }
  ],
  repoUrl
)

let dir: string
before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'chomusuke-plugins-api-'))
})
after(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function withApi(
  runtime: PluginRuntime,
  run: (api: ReturnType<typeof createPluginsApi>, store: ProviderSettingsStore, rebuilt: () => number) => Promise<void>
) {
  const store = new ProviderSettingsStore(path.join(dir, `p-${Math.random()}.json`), box)
  await store.load()
  await store.installPlugins(repoUrl, [{ manifest: jamendo, code: 'code' }])
  let rebuilds = 0
  const api = createPluginsApi({
    settings: store,
    rebuildProviders: () => {
      rebuilds++
    },
    pluginRuntime: () => runtime
  })
  await run(api, store, () => rebuilds)
}

test('importPlugins installs and rebuilds the providers', async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url === 'https://repo.example/two.json')
      return new Response(
        JSON.stringify([
          {
            manifestVersion: 1,
            type: 'stream',
            id: 'two',
            name: 'Two',
            version: '1.0.0',
            code: 'https://repo.example/two.js',
            hosts: ['two.example']
          }
        ])
      )
    if (url === 'https://repo.example/two.js') return new Response('code-two')
    return new Response('', { status: 404 })
  }) as typeof fetch
  installPlatform({ ...(nodePlatform as NonNullable<typeof nodePlatform>), fetch: fetcher })
  try {
    await withApi({ call: async () => true }, async (api, store, rebuilt) => {
      const before = rebuilt()
      const result = await api.importPlugins('https://repo.example/two.json', 'provider')
      assert.equal(result.ok, true)
      assert.deepEqual(
        store.list().map(p => p.id),
        ['archive', 'plugin-jamendo', 'plugin-two']
      )
      assert.equal(rebuilt(), before + 1)
      assert.deepEqual(await api.importPlugins('https://repo.example/two.json', 'nope'), {
        ok: false,
        error: 'Unknown plugin type.'
      })
    })
  } finally {
    installPlatform(nodePlatform as NonNullable<typeof nodePlatform>)
  }
})

test('testPlugin reports a working plugin', () =>
  withApi({ call: async () => true }, async api => {
    assert.deepEqual(await api.testPlugin('plugin-jamendo'), { ok: true, message: 'Jamendo is working.' })
  }))

test('testPlugin passes on the plugin’s own error and never flags a bot check', () =>
  withApi(
    {
      call: async () => {
        throw new PluginError('Jamendo: bot check')
      }
    },
    async api => {
      const result = await api.testPlugin('plugin-jamendo')
      assert.deepEqual(result, { ok: false, error: 'Jamendo: bot check' })
      assert.equal('challenge' in result, false)
    }
  ))

test('testPlugin answers a missing plugin and an unexpected failure with a message', () =>
  withApi(
    {
      call: async () => {
        throw new Error('boom')
      }
    },
    async api => {
      assert.deepEqual(await api.testPlugin('plugin-gone'), { ok: false, error: 'That plugin no longer exists.' })
      assert.deepEqual(await api.testPlugin('plugin-jamendo'), { ok: false, error: 'The plugin isn’t working.' })
    }
  ))
