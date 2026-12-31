import { sha1Hex } from '../hash.ts'
import { FetchError, fetchBodyOrMagnet } from '../http.ts'
import { logger } from '../log.ts'
import { sanitizeThirdPartyMagnet, stripPrivateEndpoints } from '../net.ts'
import { type ChartWanted, wantedFromRef } from '../providers/chart-match.ts'
import type { MusicProvider, Playable, ProviderResults } from '../providers/types.ts'
import { parseSource, SourceError } from '../source.ts'
import {
  hostAllowed,
  missingRequired,
  PluginError,
  type PluginManifest,
  sanitizeChartEntries,
  sanitizeResolvedTrack,
  sanitizeResults,
  sanitizeStreamAlbum,
  sanitizeStreamResults
} from './manifest.ts'

const log = logger('plugins')

export type PluginMethod = 'test' | 'search' | 'browse' | 'open' | 'resolve'

/** Runs a plugin's code (in production: a sandboxed worker, see host.ts). */
export interface PluginRuntime {
  call(method: PluginMethod, args: unknown, signal?: AbortSignal): Promise<unknown>
  /** Starts the sandbox ahead of the first call; resolves when it runs, rejects if it can't start. */
  warm?(): Promise<void>
}

/** How long after the providers are (re)built their sandboxes start warming, so the app's own start comes first. */
const WARM_DELAY_MS = 2000

/**
 * Starts the sandboxes of the plugins that search (charts are only browsed) one after another, so the first search
 * doesn't wait for them to start. One at a time: each desktop sandbox is a renderer process of its own.
 */
export async function warmPlugins(runtimes: PluginRuntime[], delayMs = WARM_DELAY_MS): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, delayMs))
  for (const runtime of runtimes) await runtime.warm?.().catch(() => {})
}

/** Finds a chart entry on the torrent providers and opens it (ProviderRegistry.findRelease). */
export type FindRelease = (wanted: ChartWanted, signal?: AbortSignal) => Promise<Playable>

const TORRENT_MAX_BYTES = 10 * 1024 * 1024
const TIMEOUT_MS = 20_000

export const pluginProviderId = (manifest: PluginManifest): string => `plugin-${manifest.id}`

function magnetOrThrow(uri: string): string {
  const source = parseSource(uri)
  if (source.kind !== 'magnet') throw new SourceError('The plugin returned an invalid magnet link.')
  return sanitizeThirdPartyMagnet(source.uri)
}

/**
 * A plugin answers with a list (one page only) or `{ results, hasMore }` when it can page. Anything else is
 * passed through so the sanitizers reject it.
 */
export function unpage(raw: unknown): { items: unknown; hasMore: boolean } {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'results' in raw) {
    const { results, hasMore } = raw as { results: unknown; hasMore?: unknown }
    return { items: results, hasMore: hasMore === true }
  }
  return { items: raw, hasMore: false }
}

/**
 * Adapts a plugin to the provider interface. Whatever the plugin returns is re-validated, and opening a result
 * downloads only from the plugin's declared hosts (or uses its magnet link), with private trackers stripped.
 * Chart plugins never supply torrents: their entries open through `findRelease`.
 */
export function createPluginProvider(
  manifest: PluginManifest,
  runtime: PluginRuntime,
  options: Record<string, string | boolean>,
  findRelease?: FindRelease
): MusicProvider {
  if (manifest.type === 'chart') return createChartProvider(manifest, runtime, options, findRelease)
  if (manifest.type === 'stream') return createStreamProvider(manifest, runtime, options)
  const results = async (
    method: PluginMethod,
    args: Record<string, unknown>,
    signal: AbortSignal,
    page = 1
  ): Promise<ProviderResults> => {
    assertConfigured(manifest, options)
    const { items, hasMore } = unpage(await runtime.call(method, { ...args, page, options }, signal))
    const albums = sanitizeResults(items, manifest)
    logRejected(manifest, method, items, albums.length)
    return { albums, songs: [], hasMore: hasMore && albums.length > 0 }
  }
  const browsable = manifest.categories.length > 0

  return {
    id: pluginProviderId(manifest),
    name: manifest.name,
    layout: manifest.layout,
    search: (query, signal, page) => results('search', { query }, signal, page),
    categories: browsable ? manifest.categories : undefined,
    browse: browsable ? (category, signal, page) => results('browse', { category }, signal, page) : undefined,

    async open(album, signal): Promise<Playable> {
      let ref: { link?: string; hash?: string }
      try {
        ref = JSON.parse(album.ref)
      } catch {
        throw new SourceError('That result is no longer available.')
      }
      if (ref.link?.startsWith('magnet:'))
        return {
          kind: 'torrent',
          torrent: magnetOrThrow(ref.link),
          hints: { title: album.title, artist: album.artist }
        }
      if (ref.link) {
        try {
          // Only the hosts the plugin declared, https only.
          const result = await fetchBodyOrMagnet(ref.link, {
            maxBytes: TORRENT_MAX_BYTES,
            timeoutMs: TIMEOUT_MS,
            accept: 'application/x-bittorrent, application/octet-stream;q=0.9, */*;q=0.5',
            allowHost: host => hostAllowed(host, manifest.hosts),
            signal
          })
          const torrent =
            result.kind === 'magnet' ? magnetOrThrow(result.uri) : await stripPrivateEndpoints(result.body)
          return { kind: 'torrent', torrent, hints: { title: album.title, artist: album.artist } }
        } catch (err) {
          if (err instanceof SourceError) throw err
          if (err instanceof FetchError && err.kind === 'blocked-host') {
            throw new SourceError(`${manifest.name} tried to download from a site it didn't declare.`)
          }
          throw new SourceError(`Couldn't download that torrent from ${manifest.name}.`)
        }
      }
      if (ref.hash) return { kind: 'torrent', torrent: magnetOrThrow(`magnet:?xt=urn:btih:${ref.hash}`) }
      throw new SourceError('That result has no download link.')
    }
  }
}

function assertConfigured(manifest: PluginManifest, options: Record<string, string | boolean>): void {
  const missing = missingRequired(manifest, options)
  if (missing.length > 0) {
    throw new SourceError(
      `${manifest.name} needs your ${missing.join(' and ')}: open Settings → Plugins and press its edit button.`
    )
  }
}

/** Says in the log when a plugin handed back results that were thrown away, which looks like "no results" to the user. */
function logRejected(manifest: PluginManifest, method: string, items: unknown, kept: number): void {
  if (!Array.isArray(items) || items.length <= kept) return
  log.warn(
    `${manifest.id}: ${method} returned ${items.length} item(s) but only ${kept} passed the checks` +
      ' (each needs a title and a usable link, hash or id on a host the plugin declared)'
  )
}

/**
 * A stream plugin: search/browse find albums or tracks by an `id`, and `open` turns one into tracks with https audio
 * URLs, which HttpSource plays.
 */
function createStreamProvider(
  manifest: PluginManifest,
  runtime: PluginRuntime,
  options: Record<string, string | boolean>
): MusicProvider {
  const results = async (
    method: 'search' | 'browse',
    args: Record<string, unknown>,
    signal: AbortSignal,
    page = 1
  ): Promise<ProviderResults> => {
    assertConfigured(manifest, options)
    const { items, hasMore } = unpage(await runtime.call(method, { ...args, page, options }, signal))
    const albums = sanitizeStreamResults(items, manifest)
    logRejected(manifest, method, items, albums.length)
    return { albums, songs: [], hasMore: hasMore && albums.length > 0 }
  }
  const browsable = manifest.categories.length > 0

  return {
    id: pluginProviderId(manifest),
    name: manifest.name,
    layout: manifest.layout,
    delivery: 'http',
    search: (query, signal, page) => results('search', { query }, signal, page),
    categories: browsable ? manifest.categories : undefined,
    browse: browsable ? (category, signal, page) => results('browse', { category }, signal, page) : undefined,

    async open(album, signal): Promise<Playable> {
      let id: string
      try {
        id = String((JSON.parse(album.ref) as { id: unknown }).id)
      } catch {
        throw new SourceError('That result is no longer available.')
      }
      assertConfigured(manifest, options)
      try {
        const opened = sanitizeStreamAlbum(await runtime.call('open', { id, options }, signal), manifest)
        return {
          kind: 'http',
          // Stable per plugin and source id, so reopening an album gives the same album.
          id: sha1Hex(`${manifest.id}:${id}`),
          origin: { provider: pluginProviderId(manifest), id },
          title: opened.title ?? album.title,
          artist: opened.artist ?? album.artist,
          coverUrl: opened.coverUrl ?? album.artwork,
          tracks: opened.tracks
        }
      } catch (err) {
        if (err instanceof PluginError) throw new SourceError(err.message)
        throw err
      }
    },

    async resolveTrack(ref, signal) {
      assertConfigured(manifest, options)
      try {
        return sanitizeResolvedTrack(await runtime.call('resolve', { ref, options }, signal), manifest)
      } catch (err) {
        if (err instanceof PluginError) throw new SourceError(err.message)
        throw err
      }
    }
  }
}

/** A chart plugin: browse-only; opening an entry searches the torrent providers for it. */
function createChartProvider(
  manifest: PluginManifest,
  runtime: PluginRuntime,
  options: Record<string, string | boolean>,
  findRelease: FindRelease | undefined
): MusicProvider {
  return {
    id: pluginProviderId(manifest),
    name: manifest.name,
    layout: 'cards',
    chart: true,
    search: async () => ({ albums: [], songs: [] }),
    categories: manifest.categories,
    region: manifest.region && {
      current:
        typeof options[manifest.region.option] === 'string'
          ? String(options[manifest.region.option]).toLowerCase()
          : '',
      worldwide: manifest.region.worldwide,
      ...(manifest.region.categories ? { categories: manifest.region.categories } : {})
    },
    browse: async (category, signal, page = 1, region) => {
      // A country picked in Explore replaces the saved one for this call only.
      const asked = manifest.region && region !== undefined ? { ...options, [manifest.region.option]: region } : options
      const { items, hasMore } = unpage(await runtime.call('browse', { category, page, options: asked }, signal))
      const albums = sanitizeChartEntries(items, manifest)
      return { albums, songs: [], hasMore: hasMore && albums.length > 0 }
    },

    async open(album, signal): Promise<Playable> {
      const wanted = wantedFromRef(album.ref)
      if (!wanted) throw new SourceError('That chart entry is no longer available.')
      if (!findRelease) throw new SourceError('Charts can’t be played here.')
      return findRelease(wanted, signal)
    }
  }
}

export async function testPlugin(
  manifest: PluginManifest,
  runtime: PluginRuntime,
  options: Record<string, string | boolean>
): Promise<string> {
  const missing = missingRequired(manifest, options)
  if (missing.length > 0) throw new PluginError(`Enter your ${missing.join(' and ')} first (the edit button).`)
  const result = await runtime.call('test', { options })
  if (result !== true) throw new PluginError(`${manifest.name} reported a problem.`)
  return `${manifest.name} is working.`
}
