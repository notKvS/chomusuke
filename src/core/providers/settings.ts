import type { PluginOptionView, PluginUpdateState, ProviderSettingsView } from '../../shared/types.ts'
import { sha256Hex } from '../hash.ts'
import { readJsonFile, writeJsonFile } from '../json-file.ts'
import { logger } from '../log.ts'
import { isPrivateHost } from '../net.ts'
import { dirName, joinPath } from '../paths.ts'
import { files } from '../platform.ts'
import { missingRequired, type PluginManifest, parseRepository } from '../plugin-host/manifest.ts'

const log = logger('sources')

/** Encrypts secrets at rest; Electron's safeStorage (DPAPI / Keychain / libsecret) in the app, a fake in tests. */
export interface SecretBox {
  available(): boolean
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

/** User-facing validation/storage error. */
export class SettingsError extends Error {
  name = 'SettingsError'
}

interface StoredPlugin {
  type: 'plugin'
  id: string
  enabled: boolean
  /** Repository manifest URL it was installed from */
  repository: string
  manifest: PluginManifest
  /** SHA-256 of the code file, checked on every launch */
  codeSha256: string
  options: Record<string, string | boolean>
  /** SecretBox ciphertexts for secret options */
  secrets: Record<string, string>
}

type StoredProvider =
  | { type: 'archive'; id: 'archive'; enabled: boolean }
  | {
      type: 'torznab'
      id: string
      name: string
      url: string
      enabled: boolean
      apiKey?: string /* SecretBox ciphertext */
    }
  | StoredPlugin

/** What the registry needs to build providers; never sent to the UI (it holds decrypted keys and plugin code). */
export type EnabledProvider =
  | { type: 'archive' }
  | { type: 'torznab'; id: string; name: string; url: string; apiKey: string }
  | {
      type: 'plugin'
      manifest: PluginManifest
      code: string
      codeSha256: string
      options: Record<string, string | boolean>
    }

const FILE_VERSION = 1
const MAX_TORZNAB = 20
const NAME = /^[^\p{Cc}]{1,60}$/u
const API_KEY = /^[\x21-\x7e]{1,200}$/
const ID = /^torznab-[a-f0-9]{8}$/
const MAX_PLUGINS = 50
const MAX_OPTION_LENGTH = 500

/** Repositories may use plain http only on the user's own network. */
export function validateRepositoryUrl(raw: unknown): { url: string; privateHttp: boolean } {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048)
    throw new SettingsError('Enter the repository’s manifest URL.')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new SettingsError('That isn’t a valid URL.')
  }
  if (url.username || url.password) throw new SettingsError('Links with credentials aren’t supported.')
  const privateHttp = url.protocol === 'http:' && isPrivateHost(url.hostname)
  if (url.protocol !== 'https:' && !privateHttp) throw new SettingsError('Plugin repositories must use https.')
  return { url: url.toString(), privateHttp }
}

/** The stored (normalised) manifest in the format parseRepository accepts, for re-validation on load. */
function toRawManifest(manifest: PluginManifest): Record<string, unknown> {
  return {
    manifestVersion: 1,
    // Saved before chart plugins existed: those were all torrent plugins.
    type: manifest.type ?? 'torrent',
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description,
    code: manifest.codeUrl,
    hosts: manifest.hosts,
    layout: manifest.layout,
    categories: manifest.categories,
    options: manifest.options,
    setup: manifest.setup,
    session: manifest.session,
    region: manifest.region,
    enabledByDefault: manifest.enabledByDefault
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const archiveEntry = (): StoredProvider => ({ type: 'archive', id: 'archive', enabled: true })

/**
 * Checks a Torznab feed URL and returns it normalised. Throws {@link SettingsError} for anything unusable, including
 * credentials or a query string in the URL, and plain http outside the local network (the API key travels in the query).
 */
export function validateTorznabUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length > 2048) throw new SettingsError('Enter the indexer’s Torznab URL.')
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new SettingsError('That isn’t a valid URL.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SettingsError('Use an http:// or https:// URL.')
  if (url.username || url.password) throw new SettingsError('Put the API key in its own field, not in the URL.')
  if (url.search || url.hash) throw new SettingsError('Leave the query string out of the URL — Chomusuke adds it.')
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname)) {
    throw new SettingsError('Use https for indexers outside your own network.')
  }
  return url.toString()
}

/**
 * The user's sources (`providers.json`): the Internet Archive, Torznab indexers and installed plugins. API keys are
 * encrypted with the OS credential store ({@link SecretBox}) and never returned to the renderer; plugin code lives
 * in its own files and is checked against its SHA-256 on load, so code edited on disk is not run.
 */
export class ProviderSettingsStore {
  private entries: StoredProvider[] = [archiveEntry()]
  private readonly codes = new Map<string, string>()
  /** Bundled plugins the user removed; they are not reinstalled. */
  private dismissed = new Set<string>()
  /** Plugins installed from repositories are checked for new versions now and then. */
  private autoUpdatePlugins = true
  private lastPluginCheck: string | undefined
  private readonly file: string
  private readonly box: SecretBox
  private readonly pluginsDir: string

  constructor(file: string, box: SecretBox, pluginsDir = joinPath(dirName(file), 'plugins')) {
    this.file = file
    this.box = box
    this.pluginsDir = pluginsDir
  }

  private codeFile(manifest: PluginManifest): string {
    return joinPath(this.pluginsDir, `${manifest.id}.js`)
  }

  /** Loads saved settings; unreadable or invalid entries are dropped rather than trusted. */
  async load(): Promise<void> {
    const raw = await readJsonFile(this.file)
    if (!raw) {
      this.entries = [archiveEntry()]
      return
    }
    const list = isRecord(raw) && Array.isArray(raw.providers) ? raw.providers : []
    this.dismissed = new Set(
      isRecord(raw) && Array.isArray(raw.dismissedPlugins)
        ? raw.dismissedPlugins.filter(v => typeof v === 'string')
        : []
    )
    if (isRecord(raw) && typeof raw.autoUpdatePlugins === 'boolean') this.autoUpdatePlugins = raw.autoUpdatePlugins
    if (isRecord(raw) && typeof raw.lastPluginCheck === 'string' && !Number.isNaN(Date.parse(raw.lastPluginCheck)))
      this.lastPluginCheck = raw.lastPluginCheck
    const entries: StoredProvider[] = []
    // In the saved order: it is the order sources are searched in, which the user can change.
    for (const item of list) {
      if (!isRecord(item)) continue
      if (item.type === 'plugin') {
        const plugin = await this.loadPlugin(item)
        if (plugin) entries.push(plugin)
      }
      if (item.type === 'archive') entries.push({ type: 'archive', id: 'archive', enabled: item.enabled !== false })
      if (item.type === 'torznab' && typeof item.id === 'string' && ID.test(item.id)) {
        try {
          entries.push({
            type: 'torznab',
            id: item.id,
            name: typeof item.name === 'string' && NAME.test(item.name) ? item.name : 'Torznab indexer',
            url: validateTorznabUrl(item.url),
            enabled: item.enabled !== false,
            apiKey: typeof item.apiKey === 'string' ? item.apiKey : undefined
          })
        } catch (err) {
          log.warn(`skipping the saved indexer ${item.id}: it no longer passes validation:`, err)
        }
      }
    }
    if (!entries.some(e => e.type === 'archive')) entries.unshift(archiveEntry())
    this.entries = entries.slice(0, MAX_TORZNAB + MAX_PLUGINS + 1)
    log.info('loaded:', this.entries.map(e => `${e.id}${e.enabled ? '' : ' (off)'}`).join(', '))
  }

  /** Re-validates a saved plugin and checks its code file wasn't changed behind our back. */
  private async loadPlugin(item: Record<string, unknown>): Promise<StoredPlugin | undefined> {
    try {
      if (typeof item.repository !== 'string' || !isRecord(item.manifest) || typeof item.codeSha256 !== 'string')
        return undefined
      const { url, privateHttp } = validateRepositoryUrl(item.repository)
      const [manifest] = parseRepository([toRawManifest(item.manifest as unknown as PluginManifest)], url, privateHttp)
      const code = await files().readText(this.codeFile(manifest))
      if (code === undefined) throw new Error('its code file is missing')
      if (sha256Hex(code) !== item.codeSha256) {
        log.error(`plugin ${manifest.id} was modified on disk; skipping it`)
        return undefined
      }
      this.codes.set(manifest.id, code)
      const options: Record<string, string | boolean> = {}
      const secrets: Record<string, string> = {}
      for (const [key, option] of Object.entries(manifest.options)) {
        const value = isRecord(item.options) ? item.options[key] : undefined
        const secret = isRecord(item.secrets) ? item.secrets[key] : undefined
        if (option.secret && typeof secret === 'string') secrets[key] = secret
        if (!option.secret && typeof value === option.type) options[key] = value as string | boolean
      }
      return {
        type: 'plugin',
        id: `plugin-${manifest.id}`,
        enabled: item.enabled !== false,
        repository: url,
        manifest,
        codeSha256: item.codeSha256,
        options,
        secrets
      }
    } catch (err) {
      log.warn(`skipping a saved plugin that no longer loads (${String(item.repository)}):`, err)
      return undefined
    }
  }

  /**
   * Installs or updates plugins from a repository (code already downloaded and validated). `bundled`: they ship
   * inside the app, so an update that changes their hosts (e.g. a new mirror) is trusted like the rest of it.
   */
  async installPlugins(
    repository: string,
    installs: Array<{ manifest: PluginManifest; code: string }>,
    bundled = false
  ): Promise<void> {
    // Check the limit for the whole batch before touching disk, so files and settings never diverge.
    const installed = new Set(this.entries.filter(e => e.type === 'plugin').map(e => e.id))
    const added = installs.filter(({ manifest }) => !installed.has(`plugin-${manifest.id}`)).length
    if (installed.size + added > MAX_PLUGINS) throw new SettingsError('That’s enough plugins.')

    await files().makeDir(this.pluginsDir)
    for (const { manifest, code } of installs) {
      const id = `plugin-${manifest.id}`
      this.dismissed.delete(manifest.id)
      const index = this.entries.findIndex(e => e.id === id)
      await files().writeText(this.codeFile(manifest), code)
      this.codes.set(manifest.id, code)
      const previous = index >= 0 ? this.entries[index] : undefined
      // Saved options/secrets only carry over to an update of the same plugin: same repository and the
      // same hosts (any hosts for the app's own bundled plugins). A different repository reusing the id must not
      // receive the user's keys.
      const sameSource =
        previous?.type === 'plugin' &&
        previous.repository === repository &&
        (bundled || [...previous.manifest.hosts].sort().join() === [...manifest.hosts].sort().join())
      const kept = sameSource && previous?.type === 'plugin' ? previous : undefined
      const entry: StoredPlugin = {
        type: 'plugin',
        id,
        enabled: kept?.enabled ?? manifest.enabledByDefault,
        repository,
        manifest,
        codeSha256: sha256Hex(code),
        options: Object.fromEntries(Object.entries(kept?.options ?? {}).filter(([key]) => key in manifest.options)),
        secrets: Object.fromEntries(
          Object.entries(kept?.secrets ?? {}).filter(([key]) => manifest.options[key]?.secret)
        )
      }
      if (index >= 0) this.entries[index] = entry
      else this.entries.push(entry)
      log.info(`${index >= 0 ? 'updated' : 'installed'} ${manifest.id} ${manifest.version} from ${repository}`)
    }
    await this.persist()
  }

  /**
   * Installs bundled plugins the user hasn't removed, and updates installed ones that came from the bundle
   * when the shipped code or version changes. Plugins the user installed from elsewhere are left alone.
   */
  async syncBundled(repository: string, bundled: Array<{ manifest: PluginManifest; code: string }>): Promise<void> {
    const pending = bundled.filter(({ manifest, code }) => {
      const entry = this.entries.find(e => e.id === `plugin-${manifest.id}`)
      if (!entry) return !this.dismissed.has(manifest.id)
      if (entry.type !== 'plugin' || entry.repository !== repository) return false
      return entry.codeSha256 !== sha256Hex(code) || entry.manifest.version !== manifest.version
    })
    if (pending.length > 0) await this.installPlugins(repository, pending, true)
  }

  get pluginUpdates(): PluginUpdateState {
    return { autoUpdate: this.autoUpdatePlugins, ...(this.lastPluginCheck ? { lastCheck: this.lastPluginCheck } : {}) }
  }

  async setAutoUpdatePlugins(enabled: unknown): Promise<void> {
    if (typeof enabled !== 'boolean') throw new SettingsError('Invalid setting.')
    this.autoUpdatePlugins = enabled
    await this.persist()
  }

  async markPluginsChecked(at: Date): Promise<void> {
    this.lastPluginCheck = at.toISOString()
    await this.persist()
  }

  /** Repositories installed plugins came from. Bundled ones (an unreachable `.invalid` address) update with the app. */
  pluginRepositories(): string[] {
    const repositories = this.entries.flatMap(e => (e.type === 'plugin' ? [e.repository] : []))
    return [...new Set(repositories)].filter(url => !new URL(url).hostname.endsWith('.invalid'))
  }

  /**
   * Updates the plugins already installed from `repository` to the versions it now lists. Plugins that aren't
   * installed are left out, and so is any update that asks for other websites than before: those wait for the user
   * to add the repository again, so new sites (and the saved sign-in) are never handed over without asking.
   */
  async applyRepositoryUpdate(
    repository: string,
    installs: Array<{ manifest: PluginManifest; code: string }>
  ): Promise<{ updated: string[]; needsReview: string[] }> {
    const sameHosts = (a: string[], b: string[]) => [...a].sort().join() === [...b].sort().join()
    const updates: Array<{ manifest: PluginManifest; code: string }> = []
    const needsReview: string[] = []
    for (const install of installs) {
      const entry = this.entries.find(e => e.id === `plugin-${install.manifest.id}`)
      if (entry?.type !== 'plugin' || entry.repository !== repository) continue
      if (entry.codeSha256 === sha256Hex(install.code) && entry.manifest.version === install.manifest.version) continue
      if (sameHosts(entry.manifest.hosts, install.manifest.hosts)) updates.push(install)
      else needsReview.push(entry.manifest.name)
    }
    if (updates.length > 0) await this.installPlugins(repository, updates)
    return { updated: updates.map(({ manifest }) => manifest.name), needsReview }
  }

  /** Saves option values; for secrets, an empty string keeps the saved value. */
  async setPluginOptions(id: unknown, values: unknown): Promise<void> {
    const entry = this.entries.find(e => e.id === id)
    if (entry?.type !== 'plugin') throw new SettingsError('That plugin no longer exists.')
    if (!isRecord(values)) throw new SettingsError('Invalid options.')
    for (const [key, option] of Object.entries(entry.manifest.options)) {
      const value = values[key]
      if (value === undefined) continue
      if (typeof value !== option.type) throw new SettingsError(`“${option.label}” has the wrong type.`)
      if (typeof value === 'string' && value.length > MAX_OPTION_LENGTH)
        throw new SettingsError(`“${option.label}” is too long.`)
      if (option.secret) {
        if (value === '') continue
        if (!this.box.available()) throw new SettingsError('Secure storage isn’t available, so secrets can’t be saved.')
        entry.secrets[key] = this.box.encrypt(value as string)
      } else {
        entry.options[key] = value as string | boolean
      }
    }
    await this.persist()
  }

  pluginConfig(id: unknown): Extract<EnabledProvider, { type: 'plugin' }> {
    const entry = this.entries.find(e => e.id === id)
    if (entry?.type !== 'plugin') throw new SettingsError('That plugin no longer exists.')
    return this.pluginRuntimeConfig(entry)
  }

  private pluginRuntimeConfig(entry: StoredPlugin): Extract<EnabledProvider, { type: 'plugin' }> {
    const options: Record<string, string | boolean> = {}
    for (const [key, option] of Object.entries(entry.manifest.options)) {
      if (option.secret) {
        options[key] = entry.secrets[key] ? this.box.decrypt(entry.secrets[key]) : ''
      } else {
        options[key] = entry.options[key] ?? option.default ?? (option.type === 'boolean' ? false : '')
      }
    }
    const code = this.codes.get(entry.manifest.id) ?? ''
    return { type: 'plugin', manifest: entry.manifest, code, codeSha256: entry.codeSha256, options }
  }

  list(): ProviderSettingsView[] {
    return this.entries.map((entry): ProviderSettingsView => {
      if (entry.type === 'archive')
        return { id: entry.id, type: entry.type, name: 'Internet Archive', enabled: entry.enabled, builtIn: true }
      if (entry.type === 'torznab') {
        return {
          id: entry.id,
          type: entry.type,
          name: entry.name,
          enabled: entry.enabled,
          builtIn: false,
          url: entry.url,
          hasApiKey: !!entry.apiKey
        }
      }
      const options = Object.entries(entry.manifest.options).map(
        ([key, option]): PluginOptionView => ({
          key,
          type: option.type,
          label: option.label,
          description: option.description,
          secret: option.secret,
          required: option.required,
          placeholder: option.placeholder,
          ...(option.secret
            ? { hasValue: Boolean(entry.secrets[key]) }
            : { value: entry.options[key] ?? option.default })
        })
      )
      return {
        id: entry.id,
        type: 'plugin',
        name: entry.manifest.name,
        enabled: entry.enabled,
        builtIn: false,
        url: entry.repository,
        version: entry.manifest.version,
        description: entry.manifest.description,
        hosts: entry.manifest.hosts,
        options,
        setup: entry.manifest.setup,
        needsSetup: missingRequired(entry.manifest, this.pluginRuntimeConfig(entry).options).length > 0,
        ...(entry.manifest.type === 'chart' ? { chart: true } : {})
      }
    })
  }

  /**
   * Validates a Torznab form. Returns the plain config (with the saved key when the form leaves it blank)
   * so it can be tested before saving.
   */
  resolveTorznab(input: unknown): { id?: string; name: string; url: string; apiKey: string } {
    if (!isRecord(input)) throw new SettingsError('Fill in the indexer details.')
    const id = typeof input.id === 'string' && input.id ? input.id : undefined
    const existing = id ? this.entries.find(e => e.type === 'torznab' && e.id === id) : undefined
    if (id && !existing) throw new SettingsError('That indexer no longer exists.')

    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!NAME.test(name)) throw new SettingsError('Give the indexer a name (up to 60 characters).')
    const url = validateTorznabUrl(input.url)

    const typedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    let apiKey = typedKey
    if (!typedKey && existing?.type === 'torznab' && existing.apiKey) {
      // Never send a saved key to a different server than the one it was saved for.
      if (new URL(existing.url).origin !== new URL(url).origin) {
        throw new SettingsError('Re-enter the API key for the new address.')
      }
      apiKey = this.box.decrypt(existing.apiKey)
    }
    if (!API_KEY.test(apiKey)) throw new SettingsError('Enter the indexer’s API key.')
    return { id, name, url, apiKey }
  }

  async saveTorznab(input: unknown): Promise<void> {
    const config = this.resolveTorznab(input)
    if (!this.box.available()) {
      throw new SettingsError('Secure storage isn’t available on this system, so the API key can’t be saved.')
    }
    const entry: StoredProvider = {
      type: 'torznab',
      id: config.id ?? `torznab-${crypto.randomUUID().slice(0, 8)}`,
      name: config.name,
      url: config.url,
      enabled: true,
      apiKey: this.box.encrypt(config.apiKey)
    }
    const index = this.entries.findIndex(e => e.id === entry.id)
    if (index >= 0) {
      entry.enabled = this.entries[index].enabled
      this.entries[index] = entry
    } else {
      if (this.entries.filter(e => e.type === 'torznab').length >= MAX_TORZNAB)
        throw new SettingsError('That’s enough indexers.')
      this.entries.push(entry)
    }
    await this.persist()
  }

  async setEnabled(id: unknown, enabled: unknown): Promise<void> {
    const entry = this.entries.find(e => e.id === id)
    if (!entry || typeof enabled !== 'boolean') throw new SettingsError('That source no longer exists.')
    entry.enabled = enabled
    await this.persist()
  }

  /**
   * Puts the listed sources in this order, which is the order they are searched in and shown in the results. They
   * take the places the same sources held; sources that aren't listed stay where they are.
   */
  async reorder(ids: unknown): Promise<void> {
    const wanted: string[] = Array.isArray(ids) && ids.every(id => typeof id === 'string') ? ids : []
    const known = new Map(this.entries.map(entry => [entry.id, entry]))
    if (wanted.length === 0 || new Set(wanted).size !== wanted.length || !wanted.every(id => known.has(id))) {
      throw new SettingsError('That order isn’t valid. Reopen Settings and try again.')
    }
    const places = this.entries.flatMap((entry, index) => (wanted.includes(entry.id) ? [index] : []))
    const next = [...this.entries]
    places.forEach((place, i) => {
      next[place] = known.get(wanted[i]) as StoredProvider
    })
    this.entries = next
    await this.persist()
    log.info('search order:', this.entries.map(e => e.id).join(', '))
  }

  async remove(id: unknown): Promise<void> {
    const entry = this.entries.find(e => e.id === id)
    if (!entry || entry.type === 'archive') throw new SettingsError('That source can’t be removed.')
    this.entries = this.entries.filter(e => e !== entry)
    if (entry.type === 'plugin') {
      this.dismissed.add(entry.manifest.id)
      this.codes.delete(entry.manifest.id)
      await files().remove(this.codeFile(entry.manifest))
    }
    await this.persist()
  }

  enabled(): EnabledProvider[] {
    const result: EnabledProvider[] = []
    for (const entry of this.entries) {
      if (!entry.enabled) continue
      if (entry.type === 'archive') result.push({ type: 'archive' })
      else if (entry.type === 'plugin') {
        try {
          result.push(this.pluginRuntimeConfig(entry))
        } catch {
          log.error(`couldn't decrypt options for ${entry.id}; skipping it`)
        }
      } else if (entry.apiKey) {
        try {
          result.push({
            type: 'torznab',
            id: entry.id,
            name: entry.name,
            url: entry.url,
            apiKey: this.box.decrypt(entry.apiKey)
          })
        } catch {
          log.error(`couldn't decrypt the API key for ${entry.id}; skipping it`)
        }
      }
    }
    return result
  }

  private async persist(): Promise<void> {
    const body = JSON.stringify(
      {
        version: FILE_VERSION,
        providers: this.entries,
        dismissedPlugins: [...this.dismissed],
        autoUpdatePlugins: this.autoUpdatePlugins,
        ...(this.lastPluginCheck ? { lastPluginCheck: this.lastPluginCheck } : {})
      },
      null,
      2
    )
    await writeJsonFile(this.file, body)
  }
}
