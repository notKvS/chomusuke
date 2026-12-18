import type { ProvidersResponse, TestResponse } from '../../shared/types.ts'
import { logger } from '../log.ts'
import { PluginError, type PluginManifest } from '../plugin-host/manifest.ts'
import type { PluginRuntime } from '../plugin-host/provider.ts'
import { testPlugin } from '../plugin-host/provider.ts'
import { downloadRepository, pluginKind } from '../plugin-host/repository.ts'
import { type ProviderSettingsStore, SettingsError } from '../providers/settings.ts'
import { settingsResult } from './providers.ts'

const log = logger('sources')

export interface PluginsApiDeps {
  settings: ProviderSettingsStore
  rebuildProviders(): void
  pluginRuntime(manifest: PluginManifest, code: string, codeSha256: string): PluginRuntime
}

/** Managing plugins: installing them from a repository, saving their options, and running their self-test. */
export function createPluginsApi(deps: PluginsApiDeps): {
  importPlugins(repositoryUrl: unknown, kind: unknown): Promise<ProvidersResponse>
  setPluginOptions(id: unknown, values: unknown): Promise<ProvidersResponse>
  testPlugin(id: unknown): Promise<TestResponse>
} {
  const { settings, rebuildProviders, pluginRuntime } = deps
  return {
    importPlugins: (repositoryUrl, kind) =>
      settingsResult(async () => {
        const wanted = pluginKind(kind)
        const { url, installs } = await downloadRepository(repositoryUrl, wanted)
        await settings.installPlugins(url, installs)
        rebuildProviders()
      }, settings),

    setPluginOptions: (id, values) =>
      settingsResult(async () => {
        await settings.setPluginOptions(id, values)
        rebuildProviders()
      }, settings),

    testPlugin: async id => {
      try {
        const config = settings.pluginConfig(id)
        const runtime = pluginRuntime(config.manifest, config.code, config.codeSha256)
        return { ok: true, message: await testPlugin(config.manifest, runtime, config.options) }
      } catch (err) {
        if (err instanceof PluginError || err instanceof SettingsError) return { ok: false, error: err.message }
        log.error('plugin test failed:', err)
        return { ok: false, error: 'The plugin isn’t working.' }
      }
    }
  }
}
