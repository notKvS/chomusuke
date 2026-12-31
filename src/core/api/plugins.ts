import type {
  PluginUpdateReport,
  PluginUpdateResponse,
  PluginUpdateState,
  ProvidersResponse,
  TestResponse
} from '../../shared/types.ts'
import { logger } from '../log.ts'
import { PluginError, type PluginManifest } from '../plugin-host/manifest.ts'
import type { PluginRuntime } from '../plugin-host/provider.ts'
import { testPlugin } from '../plugin-host/provider.ts'
import {
  downloadRepository,
  downloadRepositoryPlugins,
  pluginKind,
  type RepositoryDownload
} from '../plugin-host/repository.ts'
import { type ProviderSettingsStore, SettingsError } from '../providers/settings.ts'
import { settingsResult } from './providers.ts'

const log = logger('sources')

const CHECK_EVERY_MS = 12 * 60 * 60 * 1000
const FIRST_CHECK_DELAY_MS = 60 * 1000
const TICK_MS = 60 * 60 * 1000

/** Automatic checks run at most every 12 hours, and only while they're switched on. */
export function pluginCheckDue(state: PluginUpdateState, now: Date, every = CHECK_EVERY_MS): boolean {
  if (!state.autoUpdate) return false
  return !state.lastCheck || now.getTime() - Date.parse(state.lastCheck) >= every
}

export interface PluginsApiDeps {
  settings: ProviderSettingsStore
  rebuildProviders(): void
  pluginRuntime(manifest: PluginManifest, code: string, codeSha256: string): PluginRuntime
  /** Swappable for tests. */
  download?: (repository: string) => Promise<RepositoryDownload>
}

export function createPluginsApi(deps: PluginsApiDeps): {
  importPlugins(repositoryUrl: unknown, kind: unknown): Promise<ProvidersResponse>
  setPluginOptions(id: unknown, values: unknown): Promise<ProvidersResponse>
  testPlugin(id: unknown): Promise<TestResponse>
  getPluginUpdates(): Promise<PluginUpdateState>
  setPluginAutoUpdate(enabled: unknown): Promise<PluginUpdateState>
  updatePlugins(): Promise<PluginUpdateResponse>
  /** Checks for updates in the background while they're switched on; returns a function that stops it. */
  startAutoUpdates(): () => void
} {
  const { settings, rebuildProviders, pluginRuntime, download = downloadRepositoryPlugins } = deps

  const checkRepositories = async (): Promise<PluginUpdateReport> => {
    const report: PluginUpdateReport = { updated: [], needsReview: [], failed: [] }
    for (const repository of settings.pluginRepositories()) {
      try {
        const { installs } = await download(repository)
        const result = await settings.applyRepositoryUpdate(repository, installs)
        report.updated.push(...result.updated)
        report.needsReview.push(...result.needsReview)
      } catch (err) {
        log.warn(`plugin updates: couldn’t check ${repository}:`, err)
        report.failed.push(new URL(repository).host)
      }
    }
    await settings.markPluginsChecked(new Date())
    if (report.updated.length > 0) {
      log.info('plugin updates: updated', report.updated.join(', '))
      rebuildProviders()
    }
    return report
  }

  // One check at a time: "Check now" during a background check waits for that one.
  let running: Promise<PluginUpdateReport> | null = null
  const check = (): Promise<PluginUpdateReport> => {
    running ??= checkRepositories().finally(() => {
      running = null
    })
    return running
  }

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
    },

    getPluginUpdates: async () => settings.pluginUpdates,

    setPluginAutoUpdate: async enabled => {
      await settings.setAutoUpdatePlugins(enabled).catch(err => log.warn('plugin updates: not saved:', err))
      return settings.pluginUpdates
    },

    updatePlugins: async () => {
      try {
        const report = await check()
        return { ok: true, state: settings.pluginUpdates, report, providers: settings.list() }
      } catch (err) {
        log.error('plugin updates failed:', err)
        return { ok: false, error: 'Couldn’t check for plugin updates.' }
      }
    },

    startAutoUpdates: () => {
      const tick = () => {
        if (!pluginCheckDue(settings.pluginUpdates, new Date())) return
        void check().catch(err => log.error('plugin updates failed:', err))
      }
      const first = setTimeout(tick, FIRST_CHECK_DELAY_MS)
      const timer = setInterval(tick, TICK_MS)
      return () => {
        clearTimeout(first)
        clearInterval(timer)
      }
    }
  }
}
