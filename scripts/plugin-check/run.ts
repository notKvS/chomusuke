// The daily plugin check: loads the built plugins in Node, runs each one's steps against the real sites and reports
// what failed. Only chart, stream and Internet Archive plugins are checked; the torrent-site plugins are never loaded.
import { isHlsType, parseHlsPlaylist } from '../../src/core/hls.ts'
import { applyPluginHeaders } from '../../src/core/plugin-host/headers.ts'
import {
  hostAllowed,
  type PluginManifest,
  sanitizeChartEntries,
  sanitizeResolvedTrack,
  sanitizeResults,
  sanitizeStreamAlbum,
  sanitizeStreamResults
} from '../../src/core/plugin-host/manifest.ts'

/** What each plugin is searched for; the results must not be empty. */
export const QUERIES: Record<string, string> = {
  'youtube-music': 'daft punk',
  soundcloud: 'daft punk',
  audius: 'daft punk',
  jiosaavn: 'daft punk',
  hearthis: 'ambient',
  'wikimedia-audio': 'bach',
  khinsider: 'zelda',
  'live-music-archive': 'grateful dead',
  'free-music-archive': 'jazz',
  'great-78': 'bing crosby',
  'public-domain-classical': 'chopin',
  jamendo: 'rock',
  netlabels: 'ambient',
  'national-jukebox': 'caruso'
}

export type StepResult = { plugin: string; step: string; kind: 'ok' | 'fail' | 'warn'; detail: string; ms: number }

const STEP_TIMEOUT_MS = 20_000
const RANGE = 'bytes=0-1023'
/** The app's requests go out with a browser's User-Agent; Node's own would be refused by some sites. */
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const realFetch = globalThis.fetch

/** The plugins the check runs: charts, streams, and those whose every host is the Internet Archive. */
export function checkedPlugins(manifests: PluginManifest[]): PluginManifest[] {
  return manifests.filter(
    m =>
      m.type === 'chart' ||
      m.type === 'stream' ||
      (m.hosts.length > 0 && m.hosts.every(h => h === 'archive.org' || h.endsWith('.archive.org')))
  )
}

/**
 * YouTube asks data-centre addresses like GitHub's runners to sign in, but not home connections, where the same steps
 * pass. From the check that says nothing about the plugin, so it is a warning: no issue is filed for it.
 */
const NOT_A_BOT = /sign in to confirm you.re not a bot/i

export function classify(step: StepResult): StepResult {
  return step.kind === 'fail' && NOT_A_BOT.test(step.detail) ? { ...step, kind: 'warn' } : step
}

/**
 * The plugin's `fetch` as the app gives it: https only, no port, declared hosts only (it throws otherwise), and the
 * `X-Plugin-*` headers swapped in. The app takes a URL and plain options, so a Request is refused here too.
 */
export function sandboxedFetch(manifest: PluginManifest, fetchImpl: typeof fetch = realFetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (typeof input !== 'string' && !(input instanceof URL)) throw new TypeError('A plugin passes fetch a URL.')
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.port !== '' || !hostAllowed(url.hostname, manifest.hosts))
      throw new Error(`${manifest.name} may not fetch ${url.origin}.`)
    const headers = applyPluginHeaders(Object.fromEntries(new Headers(init?.headers)))
    if (!Object.keys(headers).some(name => name.toLowerCase() === 'user-agent'))
      headers['User-Agent'] = BROWSER_USER_AGENT
    return fetchImpl(url, { ...init, headers })
  }) as typeof fetch
}

type Paged = unknown[] | { results: unknown[] }
interface LoadedPlugin {
  test?(context: { options: Record<string, unknown> }): Promise<unknown>
  browse?(context: { category: string; options: Record<string, unknown> }): Promise<Paged>
  search?(context: { query: string; options: Record<string, unknown> }): Promise<Paged>
  open?(context: { id: string; options: Record<string, unknown> }): Promise<unknown>
  resolve?(context: { ref?: string; options: Record<string, unknown> }): Promise<unknown>
}

const listOf = (paged: unknown): unknown =>
  Array.isArray(paged) ? paged : ((paged as { results?: unknown })?.results ?? paged)

function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = err.cause instanceof Error ? ` (${err.cause.message})` : ''
  return `${err.message}${cause}`
}

/** The track's headers, with the ones a browser would refuse to set sent under their X-Plugin names. */
function trackHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers ?? {}))
    out[/^(user-agent|origin|referer)$/i.test(name) ? `X-Plugin-${name}` : name] = value
  return out
}

async function firstBytes(res: Response): Promise<number> {
  const reader = res.body?.getReader()
  if (!reader) return 0
  let total = 0
  while (total < 1024) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
  }
  await reader.cancel()
  return total
}

async function fetchAudio(url: string, headers: Record<string, string> | undefined): Promise<string> {
  const res = await fetch(url, { headers: { ...trackHeaders(headers), Range: RANGE } })
  if (res.status !== 200 && res.status !== 206) throw new Error(`HTTP ${res.status} for the audio`)
  const bytes = await firstBytes(res)
  if (bytes === 0) throw new Error('The audio came back empty')
  return `HTTP ${res.status}, ${bytes} bytes, ${res.headers.get('content-type') ?? 'no type'}`
}

async function fetchHls(url: string, headers: Record<string, string> | undefined): Promise<string> {
  // The whole playlist, never a range of it: a cut one would look live, or hide pieces.
  const res = await fetch(url, { headers: trackHeaders(headers) })
  if (!res.ok) throw new Error(`HTTP ${res.status} for the playlist`)
  const { pieces } = parseHlsPlaylist(await res.text(), url)
  if (pieces.length === 0) throw new Error('The playlist has no pieces')
  return `${pieces.length} pieces; first piece: ${await fetchAudio(pieces[0], headers)}`
}

/** A track type the plugin gave that the app drops (the track then plays as if it had none), if there is one. */
function droppedMime(raw: unknown, manifest: PluginManifest): string | undefined {
  for (const track of (raw as { tracks: unknown[] }).tracks) {
    const mime = (track as { mime?: unknown } | null)?.mime
    if (typeof mime !== 'string') continue
    try {
      if (sanitizeStreamAlbum({ tracks: [track] }, manifest).tracks[0].mime === undefined) return mime
    } catch {
      // a track the app leaves out altogether
    }
  }
  return undefined
}

const summary = (albums: { title: string; artist?: string }[]): string =>
  `${albums.length} results, first: ${[albums[0].artist, albums[0].title].filter(Boolean).join(' - ')}`

/**
 * Runs the steps of one plugin: its self-test, its categories (all of them for a chart, the first for the others), a
 * search, and for a stream plugin opening the first result and reading the start of its first track. A step that
 * throws, returns nothing or takes longer than `timeoutMs` fails. `fetch` is `fetchImpl` while the plugin runs.
 */
export async function checkPlugin(
  manifest: PluginManifest,
  plugin: unknown,
  fetchImpl: typeof fetch,
  timeoutMs = STEP_TIMEOUT_MS
): Promise<StepResult[]> {
  const loaded = plugin as LoadedPlugin
  const results: StepResult[] = []
  const options = Object.fromEntries(Object.entries(manifest.options).map(([key, o]) => [key, o.default]))
  const outerFetch = globalThis.fetch

  async function step<T>(name: string, run: () => Promise<T>, describe: (value: T) => string): Promise<T | undefined> {
    const started = Date.now()
    const abort = new AbortController()
    globalThis.fetch = ((input, init) =>
      fetchImpl(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal
      })) as typeof fetch
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort()
        reject(new Error(`timed out after ${timeoutMs} ms`))
      }, timeoutMs)
    })
    const record = (kind: StepResult['kind'], detail: string) =>
      results.push(classify({ plugin: manifest.id, step: name, kind, detail, ms: Date.now() - started }))
    try {
      const value = await Promise.race([run(), late])
      record('ok', describe(value))
      return value
    } catch (err) {
      record('fail', describeError(err))
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  const albumsOf = <A extends { title: string; artist?: string }>(
    raw: unknown,
    sanitize: (raw: unknown, m: PluginManifest) => A[]
  ) => {
    const albums = sanitize(listOf(raw), manifest)
    if (albums.length === 0) throw new Error('0 results')
    return albums
  }

  const sanitizer =
    manifest.type === 'chart'
      ? sanitizeChartEntries
      : manifest.type === 'stream'
        ? sanitizeStreamResults
        : sanitizeResults

  try {
    if (loaded.test)
      await step(
        'test',
        async () => loaded.test?.({ options }),
        () => ''
      )

    const categories = manifest.type === 'chart' ? manifest.categories : manifest.categories.slice(0, 1)
    if (loaded.browse)
      for (const category of categories)
        await step(
          `browse ${category.id}`,
          async () => albumsOf(await loaded.browse?.({ category: category.id, options }), sanitizer),
          summary
        )

    if (manifest.type === 'chart' || !loaded.search) return results
    const query = QUERIES[manifest.id]
    const found = await step(
      'search',
      async () => albumsOf(await loaded.search?.({ query, options }), sanitizer),
      summary
    )
    if (manifest.type !== 'stream' || !found || !loaded.open) return results

    const album = await step(
      'open',
      async () => {
        const raw = await loaded.open?.({ id: JSON.parse(found[0].ref).id, options })
        const opened = sanitizeStreamAlbum(raw, manifest)
        const dropped = droppedMime(raw, manifest)
        if (dropped !== undefined) throw new Error(`The app drops the track type ${dropped}`)
        return opened
      },
      value => `${value.tracks.length} tracks`
    )
    const first = album?.tracks[0]
    if (!first) return results
    // A track that came with a `ref` has its file found the way the app does when it plays.
    const track = first.url
      ? { url: first.url, headers: first.headers, mime: first.mime }
      : await step(
          'resolve',
          async () => sanitizeResolvedTrack(await loaded.resolve?.({ ref: first.ref, options }), manifest),
          value => value.url
        )
    if (!track) return results
    const hls = isHlsType(track.mime)
    await step(
      hls ? 'hls' : 'audio',
      () => (hls ? fetchHls : fetchAudio)(track.url, track.headers),
      detail => detail
    )
    return results
  } finally {
    globalThis.fetch = outerFetch
  }
}

/**
 * Checks every checked plugin in turn (they share the global `fetch`, so never at the same time). A torrent-site
 * plugin is never passed to `load`.
 */
export async function runChecks(
  manifests: PluginManifest[],
  hooks: {
    load: (manifest: PluginManifest) => Promise<unknown>
    check?: typeof checkPlugin
    onResults?: (results: StepResult[]) => void
  }
): Promise<StepResult[]> {
  const check = hooks.check ?? checkPlugin
  const all: StepResult[] = []
  for (const manifest of checkedPlugins(manifests)) {
    let results: StepResult[]
    try {
      results = await check(manifest, await hooks.load(manifest), sandboxedFetch(manifest))
    } catch (err) {
      results = [{ plugin: manifest.id, step: 'load', kind: 'fail', detail: describeError(err), ms: 0 }]
    }
    all.push(...results)
    hooks.onResults?.(results)
  }
  return all
}
