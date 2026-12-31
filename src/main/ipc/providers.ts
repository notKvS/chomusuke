import { createPluginsApi } from '../../core/api/plugins.ts'
import { PluginError } from '../../core/plugin-host/manifest.ts'
import { SettingsError } from '../../core/providers/settings.ts'
import type { TestResponse } from '../../shared/types.ts'
import { logger } from '../log.ts'
import { isBotCheckMessage } from '../plugin-host/challenge.ts'
import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

const log = logger('sources')

export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api, settings, pluginRuntime, rebuildProviders, mainWindow } = deps
  const plugins = createPluginsApi({ settings, rebuildProviders, pluginRuntime })
  plugins.startAutoUpdates()
  handle('providers:list', event => {
    assertTrustedSender(event)
    return api.listProviders()
  })

  handle('providers:save-torznab', (event, form) => {
    assertTrustedSender(event)
    return api.saveTorznab(form)
  })

  handle('providers:set-enabled', (event, id, enabled) => {
    assertTrustedSender(event)
    return api.setProviderEnabled(id, enabled)
  })

  handle('providers:reorder', (event, ids) => {
    assertTrustedSender(event)
    return api.reorderProviders(ids)
  })

  handle('providers:remove', (event, id) => {
    assertTrustedSender(event)
    return api.removeProvider(id)
  })

  handle('plugins:import', (event, repositoryUrl: unknown, kind: unknown) => {
    assertTrustedSender(event)
    return plugins.importPlugins(repositoryUrl, kind)
  })

  handle('plugins:set-options', (event, id: unknown, values: unknown) => {
    assertTrustedSender(event)
    return plugins.setPluginOptions(id, values)
  })

  handle('plugins:update-state', event => {
    assertTrustedSender(event)
    return plugins.getPluginUpdates()
  })

  handle('plugins:set-auto-update', (event, enabled: unknown) => {
    assertTrustedSender(event)
    return plugins.setPluginAutoUpdate(enabled)
  })

  handle('plugins:update', event => {
    assertTrustedSender(event)
    return plugins.updatePlugins()
  })

  handle('plugins:test', async (event, id: unknown): Promise<TestResponse> => {
    assertTrustedSender(event)
    const result = await plugins.testPlugin(id)
    return result.ok ? result : { ...result, challenge: isBotCheckMessage(result.error) }
  })

  // The site answered a plugin with a bot check: let the user pass it in a window, then the plugin reuses the cookies.
  handle('plugins:pass-bot-check', async (event, id: unknown): Promise<TestResponse> => {
    assertTrustedSender(event)
    try {
      const { manifest, code, codeSha256, options } = settings.pluginConfig(id)
      const mirror = typeof options.mirror === 'string' ? options.mirror.trim().toLowerCase() : ''
      const host = manifest.hosts.includes(mirror) ? mirror : manifest.hosts.find(h => !h.startsWith('*.'))
      if (!host) return { ok: false, error: `${manifest.name} has no site to open.` }
      const kept = await pluginRuntime(manifest, code, codeSha256).passBotCheck(`https://${host}/`, mainWindow())
      return kept > 0
        ? { ok: true, message: 'Done. Test the source again.' }
        : { ok: false, error: 'The site gave nothing to keep. Open it again and wait for the page to load first.' }
    } catch (err) {
      if (err instanceof SettingsError || err instanceof PluginError) return { ok: false, error: err.message }
      log.error('bot check window failed:', err)
      return { ok: false, error: 'Couldn’t open the site.' }
    }
  })

  handle('providers:test-torznab', (event, form) => {
    assertTrustedSender(event)
    return api.testTorznab(form)
  })
}
