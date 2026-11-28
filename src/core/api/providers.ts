import type { ProvidersResponse, TestResponse } from '../../shared/types.ts'
import { logger } from '../log.ts'
import { type ProviderSettingsStore, SettingsError } from '../providers/settings.ts'
import { TorznabError, testTorznab } from '../providers/torznab.ts'
import type { CoreApi, CoreApiDeps } from './deps.ts'

const log = logger('sources')

/** Runs a settings change and answers with the updated list of sources, or a message to show. */
export async function settingsResult(
  work: () => Promise<unknown>,
  store: ProviderSettingsStore
): Promise<ProvidersResponse> {
  try {
    await work()
    return { ok: true, providers: store.list() }
  } catch (err) {
    if (err instanceof SettingsError) return { ok: false, error: err.message }
    log.error('saving failed:', err)
    return { ok: false, error: 'Couldn’t save your sources.' }
  }
}

/**
 * Managing sources: Torznab indexers, and testing one. The providers are built once here, so search has its sources
 * from the start, and again after every change.
 */
export function createProvidersApi(
  deps: Pick<CoreApiDeps, 'settings' | 'rebuildProviders'>
): Pick<
  CoreApi,
  'listProviders' | 'saveTorznab' | 'testTorznab' | 'setProviderEnabled' | 'removeProvider' | 'reorderProviders'
> {
  const { settings, rebuildProviders } = deps
  rebuildProviders()

  return {
    listProviders: async (): Promise<ProvidersResponse> => ({ ok: true, providers: settings.list() }),

    saveTorznab: (form: unknown) =>
      settingsResult(async () => {
        await settings.saveTorznab(form)
        rebuildProviders()
      }, settings),

    setProviderEnabled: (id: unknown, enabled: unknown) =>
      settingsResult(async () => {
        await settings.setEnabled(id, enabled)
        rebuildProviders()
      }, settings),

    reorderProviders: (ids: unknown) =>
      settingsResult(async () => {
        await settings.reorder(ids)
        rebuildProviders()
      }, settings),

    removeProvider: (id: unknown) =>
      settingsResult(async () => {
        await settings.remove(id)
        rebuildProviders()
      }, settings),

    testTorznab: async (form: unknown): Promise<TestResponse> => {
      try {
        const config = settings.resolveTorznab(form)
        return { ok: true, message: await testTorznab({ ...config, id: config.id ?? 'torznab-test' }) }
      } catch (err) {
        if (err instanceof SettingsError || err instanceof TorznabError) return { ok: false, error: err.message }
        log.error('Torznab test failed:', err)
        return { ok: false, error: 'Couldn’t reach that indexer.' }
      }
    }
  }
}
