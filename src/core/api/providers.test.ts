import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TorznabForm } from '../../shared/types.ts'
import type { ProviderSettingsStore } from '../providers/settings.ts'
import { createProvidersApi } from './providers.ts'

test('saving a Torznab indexer rebuilds the providers', async () => {
  const saved: unknown[] = []
  let rebuilt = 0
  const api = createProvidersApi({
    settings: {
      saveTorznab: async (form: unknown) => {
        saved.push(form)
      },
      list: () => []
    } as Partial<ProviderSettingsStore> as ProviderSettingsStore,
    rebuildProviders: () => {
      rebuilt++
    }
  })
  const before = rebuilt
  const form: TorznabForm = { name: 'Indexer', url: 'https://indexer.example/api', apiKey: 'key' }
  assert.deepEqual(await api.saveTorznab(form), { ok: true, providers: [] })
  assert.deepEqual(saved, [form])
  assert.equal(rebuilt, before + 1)
})
