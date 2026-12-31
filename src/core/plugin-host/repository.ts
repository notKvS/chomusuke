import type { PluginKind } from '../../shared/types.ts'
import { FetchError, fetchJson, fetchText } from '../http.ts'
import { SettingsError, validateRepositoryUrl } from '../providers/settings.ts'
import { forKind, PluginError, type PluginManifest, parseRepository } from './manifest.ts'

const REPOSITORY_MAX_BYTES = 512 * 1024
const PLUGIN_CODE_MAX_BYTES = 2 * 1024 * 1024
const PLUGIN_FETCH_TIMEOUT_MS = 20_000

export const pluginKind = (value: unknown): PluginKind => {
  if (value === 'provider' || value === 'chart') return value
  throw new SettingsError('Unknown plugin type.')
}

type RepositoryDownload = { url: string; installs: Array<{ manifest: PluginManifest; code: string }> }

export type { RepositoryDownload }

/** Downloads a repository manifest and the code of every plugin of this kind that it lists. */
export async function downloadRepository(rawUrl: unknown, kind: PluginKind): Promise<RepositoryDownload> {
  const { url, installs } = await downloadRepositoryPlugins(rawUrl)
  try {
    return { url, installs: forKind(installs, kind) }
  } catch (err) {
    if (err instanceof PluginError) throw new SettingsError(err.message)
    throw err
  }
}

/** Downloads a repository manifest and the code of every plugin it lists, whatever their kind. */
export async function downloadRepositoryPlugins(rawUrl: unknown): Promise<RepositoryDownload> {
  const { url, privateHttp } = validateRepositoryUrl(rawUrl)
  const origin = new URL(url).origin
  const policy = {
    timeoutMs: PLUGIN_FETCH_TIMEOUT_MS,
    // Plain http only for a repository on your own network, and only on its own origin.
    allowHttp: (target: URL) => privateHttp && target.origin === origin
  }
  try {
    const manifests = parseRepository(
      await fetchJson(url, { ...policy, maxBytes: REPOSITORY_MAX_BYTES }),
      url,
      privateHttp
    )
    const installs = await Promise.all(
      manifests.map(async manifest => ({
        manifest,
        code: await fetchText(manifest.codeUrl, {
          ...policy,
          maxBytes: PLUGIN_CODE_MAX_BYTES,
          accept: 'text/javascript, */*;q=0.5'
        })
      }))
    )
    return { url, installs }
  } catch (err) {
    if (err instanceof PluginError || err instanceof SettingsError) throw new SettingsError(err.message)
    if (err instanceof FetchError)
      throw new SettingsError(
        `Couldn’t download the repository (${err.kind === 'status' ? `HTTP ${err.status}` : err.kind}).`
      )
    throw err
  }
}
