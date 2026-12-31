import { songFingerprint } from '../../shared/fingerprint.ts'
import { parseRegion } from '../../shared/regions.ts'
import type { ExploreOverview, ProviderSection, SearchAlbum, SearchResults, SearchSong } from '../../shared/types.ts'
import { sha256Hex } from '../hash.ts'
import { logger } from '../log.ts'
import { SourceError } from '../source.ts'
import {
  type ChartWanted,
  CLOSE_MATCH,
  chartQueries,
  chartRef,
  rankReleases,
  SURE_MATCH,
  wantedFromRef
} from './chart-match.ts'
import { TorznabError } from './torznab.ts'
import type { MusicProvider, Playable, ProviderAlbum, ProviderResults, ResolvedTrack } from './types.ts'

const log = logger('search')

const PROVIDER_TIMEOUT_MS = 25_000
/** A search waits this long for each provider: results arrive as they come, so this only bounds the slow ones. */
const SEARCH_TIMEOUT_MS = 12_000
/** How long a provider's answer to a query is reused: searching again, or a chart entry asking the same thing. */
const SEARCH_CACHE_MS = 10 * 60_000
const MAX_SEARCH_CACHE = 300
const COVERS_TIMEOUT_MS = 8000
const MAX_REMEMBERED_RESULTS = 5000
const RESULT_ID = /^[a-z0-9-]{1,40}:[a-f0-9]{24}$/
/** Best-ranked releases tried, in order, when opening a chart entry (one may fail to download). */
const CHART_ATTEMPTS = 3
/** How long a chart entry with only a close match waits for a sure one before playing the close one. */
const CLOSE_MATCH_WAIT_MS = 3000
/** Finding one track's file (see HttpTrack.ref): the player is waiting on it. */
const RESOLVE_TIMEOUT_MS = 15_000
/** How long a chart page is kept, so reopening Explore or switching back to a category doesn't fetch it again. */
const BROWSE_CACHE_MS = 10 * 60_000
const MAX_BROWSE_CACHE = 200
/** How far "Load more" can go for one search or category. */
export const MAX_PAGE = 20

type Candidate = { provider: MusicProvider; album: ProviderAlbum }

const percent = (confidence: number | undefined): string =>
  confidence === undefined ? 'no match' : `${Math.round(confidence * 100)}%`

export type CoverFill = (albums: ProviderAlbum[], signal: AbortSignal) => Promise<ProviderAlbum[]>

/**
 * Fans a query out to every enabled provider and remembers which provider/locator each result came from,
 * so the renderer can open a result by opaque id without ever handling URLs, magnets or API keys.
 */
export class ProviderRegistry {
  private providers: MusicProvider[] = []
  private readonly results = new Map<string, { provider: MusicProvider; album: ProviderAlbum }>()
  private readonly browsed = new Map<string, { at: number; section: ProviderSection }>()
  private readonly searched = new Map<string, { at: number; results: ProviderResults }>()

  private readonly fillCovers?: CoverFill

  /** Where suggested songs open from (see {@link suggest}): like a chart, it finds them on the other providers. */
  private readonly suggestions: MusicProvider = {
    id: 'suggestions',
    name: 'Suggestions',
    layout: 'cards',
    chart: true,
    search: async () => ({ albums: [], songs: [] }),
    open: (album, signal) => {
      const wanted = wantedFromRef(album.ref)
      if (!wanted) throw new SourceError('That suggestion is no longer available.')
      return this.findRelease(wanted, signal)
    }
  }

  constructor(fillCovers?: CoverFill) {
    this.fillCovers = fillCovers
  }

  setProviders(providers: MusicProvider[]): void {
    this.providers = providers
    this.browsed.clear()
    // Options or code may have changed: a provider's earlier answers aren't its answers now.
    this.searched.clear()
    // Results from providers that were removed or reconfigured can no longer be opened.
    for (const [id, entry] of this.results) {
      if (entry.provider !== this.suggestions && !providers.includes(entry.provider)) this.results.delete(id)
    }
  }

  get size(): number {
    return this.providers.length
  }

  /**
   * Searches every provider at once. `onProgress` gets the results so far each time a provider answers (the others'
   * sections are `pending`), so fast providers show without waiting for the slowest one.
   */
  async search(
    query: string,
    signal: AbortSignal,
    onProgress?: (results: SearchResults) => void
  ): Promise<SearchResults> {
    const providers = this.torrentProviders()
    log.info(`“${query}” on ${providers.map(p => p.id).join(', ') || 'no providers'}`)
    const sections: ProviderSection[] = providers.map(provider => ({
      id: provider.id,
      name: provider.name,
      layout: provider.layout,
      albums: [],
      pending: true
    }))
    // Songs stay in the providers' order whatever order they answer in.
    const songsOf: SearchSong[][] = providers.map(() => [])
    const snapshot = (): SearchResults => ({ query, songs: songsOf.flat(), sections: mergeDuplicateSongs(sections) })

    await Promise.all(
      providers.map(async (provider, index) => {
        const section: ProviderSection = { id: provider.id, name: provider.name, layout: provider.layout, albums: [] }
        try {
          const found = await timed(`search ${provider.id}`, () => this.searchOne(provider, query, signal))
          if (found.albums.length === 0 && found.songs.length === 0) {
            log.warn(`${provider.name} (${provider.id}) returned no results for “${query}”`)
          }
          section.albums = found.albums.map(album => this.remember(provider, album))
          if (found.hasMore) section.hasMore = true
          songsOf[index] = found.songs.map(song => {
            const album = this.remember(provider, song.album)
            return {
              id: `${album.id}/${song.key}`,
              key: song.key,
              title: song.title,
              artist: song.artist,
              duration: song.duration,
              album
            }
          })
        } catch (err) {
          section.error = userMessage(err, provider.name)
          if (!signal.aborted)
            log.warn(`${provider.name} (${provider.id}) gave no results for “${query}”: ${section.error}`)
        }
        sections[index] = section
        if (!signal.aborted) onProgress?.(snapshot())
      })
    )
    if (signal.aborted) {
      log.debug(`“${query}” was replaced by a newer search`)
      throw signal.reason
    }

    const results = snapshot()
    log.info(
      `“${query}”: ${results.songs.length} songs;`,
      sections.map(s => `${s.id} ${s.error ? 'failed' : `${s.albums.length} albums`}`).join(', ')
    )
    return results
  }

  /** The Explore page: the enabled charts with their categories, and whether a provider is on to play them. */
  explore(): Omit<ExploreOverview, 'deviceCountry'> {
    return {
      charts: this.chartProviders()
        .filter(p => p.browse && p.categories?.length)
        .map(p => ({
          id: p.id,
          name: p.name,
          categories: p.categories ?? [],
          ...(p.region ? { region: p.region } : {})
        })),
      canPlay: this.torrentProviders().length > 0
    }
  }

  async browse(
    providerId: unknown,
    categoryId: unknown,
    signal: AbortSignal,
    page: unknown = 1,
    region?: unknown
  ): Promise<ProviderSection> {
    const provider = this.chartProviders().find(p => p.id === providerId)
    const browse = provider?.browse
    if (!provider || !browse || !provider.categories?.some(c => c.id === categoryId)) {
      throw new SourceError('That chart can no longer be browsed.')
    }
    const pageNumber = validPage(page)
    let country: string | undefined
    if (region !== undefined && region !== null) {
      country = provider.region ? parseRegion(region, provider.region.worldwide) : undefined
      if (country === undefined) throw new SourceError('That country isn’t available for this chart.')
    }

    const key = `${provider.id}|${categoryId as string}|${pageNumber}|${country ?? 'default'}`
    const cached = this.browsed.get(key)
    if (cached && Date.now() - cached.at < BROWSE_CACHE_MS) {
      log.debug(`browse ${key}: from cache`)
      return cached.section
    }

    const section = await this.section(provider, `browse ${key}`, async () => {
      const results = await browse.call(
        provider,
        categoryId as string,
        AbortSignal.any([signal, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]),
        pageNumber,
        country
      )
      if (!this.fillCovers) return results
      const albums = await this.fillCovers(
        results.albums,
        AbortSignal.any([signal, AbortSignal.timeout(COVERS_TIMEOUT_MS)])
      )
      return { ...results, albums }
    })
    // Only good answers are kept: a failure should be tried again next time.
    if (!section.error && section.albums.length > 0) {
      this.browsed.set(key, { at: Date.now(), section })
      if (this.browsed.size > MAX_BROWSE_CACHE) this.browsed.delete(this.browsed.keys().next().value as string)
    }
    return section
  }

  /**
   * Songs suggested for you (see similar.ts) as albums the renderer can open: like chart entries, each plays by
   * finding a release on the providers. Missing covers are looked up as for charts.
   */
  async suggest(entries: Array<ChartWanted & { artwork?: string }>, signal: AbortSignal): Promise<SearchAlbum[]> {
    let albums: ProviderAlbum[] = entries.map(entry => ({
      ref: chartRef(entry),
      title: entry.title,
      artist: entry.artist,
      artwork: entry.artwork,
      chart: entry.kind
    }))
    if (this.fillCovers && albums.some(album => !album.artwork)) {
      albums = await this.fillCovers(albums, AbortSignal.any([signal, AbortSignal.timeout(COVERS_TIMEOUT_MS)])).catch(
        () => albums
      )
    }
    return albums.map(album => this.remember(this.suggestions, album))
  }

  /** Another page of one provider's albums for a search; songs only come with the first page. */
  async searchMore(providerId: unknown, query: unknown, page: unknown, signal: AbortSignal): Promise<ProviderSection> {
    const provider = this.torrentProviders().find(p => p.id === providerId)
    if (!provider) throw new SourceError('That source is no longer available.')
    if (typeof query !== 'string' || !query.trim()) throw new SourceError('Search again to see more.')
    const pageNumber = validPage(page)
    return this.section(provider, `search ${provider.id} “${query.trim()}” page ${pageNumber}`, () =>
      provider.search(query.trim(), AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]), pageNumber)
    )
  }

  /** One provider's albums as a section; a failure becomes the section's error message. */
  private async section(
    provider: MusicProvider,
    what: string,
    load: () => Promise<ProviderResults>
  ): Promise<ProviderSection> {
    const section: ProviderSection = { id: provider.id, name: provider.name, layout: provider.layout, albums: [] }
    try {
      const results = await timed(what, load)
      if (results.albums.length === 0) log.warn(`${provider.name} (${provider.id}) returned no results for ${what}`)
      section.albums = results.albums.map(album => this.remember(provider, album))
      if (results.hasMore) section.hasMore = true
    } catch (err) {
      section.error = userMessage(err, provider.name)
    }
    return section
  }

  /** The enabled providers that find songs (charts don't), in the user's order, of one kind of delivery. */
  providersOf(delivery: 'torrent' | 'http'): MusicProvider[] {
    return this.torrentProviders().filter(p => (p.delivery ?? 'torrent') === delivery)
  }

  provider(id: string): MusicProvider | undefined {
    return this.torrentProviders().find(p => p.id === id)
  }

  async open(albumId: unknown, signal?: AbortSignal): Promise<Playable> {
    const entry = typeof albumId === 'string' && RESULT_ID.test(albumId) ? this.results.get(albumId) : undefined
    if (!entry) throw new SourceError('That search result has expired — search again.')
    log.info(`opening “${entry.album.title}” from ${entry.provider.id}`)
    try {
      return await timed(`open ${entry.provider.id}`, () => entry.provider.open(entry.album, signal))
    } catch (err) {
      if (err instanceof SourceError) throw err
      throw new SourceError(userMessage(err, entry.provider.name))
    }
  }

  /** The file of an http track that came with a `ref`, from the provider that listed it. */
  async resolveTrack(providerId: string, ref: string): Promise<ResolvedTrack> {
    const provider = this.provider(providerId)
    if (!provider?.resolveTrack) {
      throw new SourceError('The plugin this track came from is off: turn it on in Settings → Plugins to play it.')
    }
    const resolve = provider.resolveTrack.bind(provider)
    try {
      return await timed(`resolve ${providerId}`, () => resolve(ref, AbortSignal.timeout(RESOLVE_TIMEOUT_MS)))
    } catch (err) {
      if (err instanceof SourceError) throw err
      throw new SourceError(userMessage(err, provider.name))
    }
  }

  /**
   * Plays a chart entry: searches the torrent providers with every query at once, stops waiting as soon as one finds
   * a sure match, and otherwise takes the best of everything found (a close match before a loose one). Then opens the
   * best-ranked releases until one works. Songs also say which track to start with.
   */
  async findRelease(wanted: ChartWanted, signal?: AbortSignal): Promise<Playable> {
    const providers = this.torrentProviders()
    const what = `“${wanted.title}” by ${wanted.artist}`
    if (providers.length === 0) {
      throw new SourceError(`Turn on a plugin (Settings → Plugins) to play ${what}.`)
    }
    log.info(`finding a release for the chart ${wanted.kind} ${what}`)
    const queries = chartQueries(wanted)
    const stop = new AbortController()
    const searching = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal
    const found: Candidate[] = []
    const seen = new Set<string>()
    // Every query on every provider at once, judged as each answers: a slow provider doesn't hold up a match
    // another one already found.
    await new Promise<void>(resolve => {
      let pending = queries.length * providers.length
      let grace: ReturnType<typeof setTimeout> | undefined
      const done = () => {
        clearTimeout(grace)
        resolve()
      }
      if (pending === 0) done()
      for (const query of queries) {
        for (const provider of providers) {
          void this.searchOne(provider, query, searching)
            .then(
              results => {
                for (const album of [...results.albums, ...results.songs.map(song => song.album)]) {
                  const key = `${provider.id}\n${album.ref}`
                  if (seen.has(key)) continue
                  seen.add(key)
                  found.push({ provider, album })
                }
                const best = rankReleases(wanted, found)[0]
                log.debug(`chart query “${query}” on ${provider.id}: best so far ${percent(best?.confidence)}`)
                if (best && best.confidence >= SURE_MATCH) done()
                // A close match is played unless a sure one turns up soon.
                else if (best && best.confidence >= CLOSE_MATCH && !grace) grace = setTimeout(done, CLOSE_MATCH_WAIT_MS)
              },
              err => {
                if (!searching.aborted)
                  log.warn(`${provider.name} (${provider.id}) failed while looking for “${query}”:`, err)
              }
            )
            .finally(() => {
              pending -= 1
              if (pending === 0) done()
            })
        }
      }
    })
    stop.abort()
    const ranked = rankReleases(wanted, found).slice(0, CHART_ATTEMPTS)
    // Opened all at once, so a failing best match doesn't make the next one start late; the best that opens wins.
    const opening = new AbortController()
    const openSignal = signal ? AbortSignal.any([signal, opening.signal]) : opening.signal
    const attempts = ranked.map(({ provider, album, confidence }) => {
      log.info(`trying “${album.title}” from ${provider.id} (${percent(confidence)} sure)`)
      const attempt = provider.open(album, openSignal)
      attempt.catch(() => {})
      return attempt
    })
    try {
      for (const [index, { provider, album }] of ranked.entries()) {
        try {
          const playable = await attempts[index]
          return {
            ...playable,
            hints:
              wanted.kind === 'album'
                ? { title: wanted.title, artist: wanted.artist }
                : { title: album.title, artist: album.artist ?? wanted.artist },
            startAt: wanted.kind === 'song' ? { title: wanted.title, artist: wanted.artist } : undefined
          }
        } catch (err) {
          if (signal?.aborted) throw err
          log.warn(`opening “${album.title}” from ${provider.id} failed:`, err)
        }
      }
    } finally {
      opening.abort()
    }
    throw new SourceError(
      ranked.length > 0
        ? `Found ${what}, but couldn’t open it. Try again later.`
        : `Couldn’t find ${what} on your plugins. Turn on more in Settings → Plugins, or search for it.`
    )
  }

  /** One provider's first page for a query, from the cache when it answered the same query lately. */
  private async searchOne(provider: MusicProvider, query: string, signal: AbortSignal): Promise<ProviderResults> {
    const key = `${provider.id}\n${query.toLowerCase()}`
    const cached = this.searched.get(key)
    if (cached && Date.now() - cached.at < SEARCH_CACHE_MS) return cached.results
    const results = await provider.search(query, AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]))
    // Only answers are kept: a failure is tried again next time.
    this.searched.delete(key)
    this.searched.set(key, { at: Date.now(), results })
    if (this.searched.size > MAX_SEARCH_CACHE) this.searched.delete(this.searched.keys().next().value as string)
    return results
  }

  private torrentProviders(): MusicProvider[] {
    return this.providers.filter(p => !p.chart)
  }

  private chartProviders(): MusicProvider[] {
    return this.providers.filter(p => p.chart)
  }

  private remember(provider: MusicProvider, album: ProviderAlbum): SearchAlbum {
    // Stable per provider+locator, so the same album keeps its id across searches.
    const id = `${provider.id}:${sha256Hex(album.ref).slice(0, 24)}`
    this.results.delete(id)
    this.results.set(id, { provider, album })
    if (this.results.size > MAX_REMEMBERED_RESULTS) {
      const oldest = this.results.keys().next().value
      if (oldest !== undefined) this.results.delete(oldest)
    }
    const { ref: _locator, ...shown } = album
    return { id, provider: provider.id, ...shown }
  }
}

/**
 * The same song from several stream sources (one title and artist) is shown once, by the first source in the user's
 * order; the others go on its `alsoOn`, to play from when it fails. Albums are never merged: releases differ.
 */
export function mergeDuplicateSongs(sections: ProviderSection[]): ProviderSection[] {
  const shown = new Map<string, SearchAlbum>()
  return sections.map(section => {
    const albums: SearchAlbum[] = []
    for (const album of section.albums) {
      const print = album.kind === 'song' ? songFingerprint(album.title, album.artist) : undefined
      const first = print === undefined ? undefined : shown.get(print)
      if (first) {
        first.alsoOn = [...(first.alsoOn ?? []), album.id]
        continue
      }
      // A copy: the same album is merged again, from scratch, in the next snapshot.
      const copy = { ...album }
      if (print !== undefined) shown.set(print, copy)
      albums.push(copy)
    }
    return { ...section, albums }
  })
}

async function timed<T>(what: string, call: () => Promise<T>): Promise<T> {
  const started = performance.now()
  const took = () => `${Math.round(performance.now() - started)} ms`
  try {
    const result = await call()
    const { albums, songs } = (result ?? {}) as { albums?: unknown[]; songs?: unknown[] }
    const counts = albums ? `: ${albums.length} albums${songs ? `, ${songs.length} songs` : ''}` : ''
    log.debug(`${what} done in ${took()}${counts}`)
    return result
  } catch (err) {
    log.warn(`${what} failed after ${took()}:`, err)
    throw err
  }
}

function userMessage(err: unknown, name: string): string {
  if (err instanceof TorznabError || err instanceof SourceError) return err.message
  return `Couldn't reach ${name}.`
}

function validPage(page: unknown): number {
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > MAX_PAGE)
    throw new SourceError('That page isn’t available.')
  return page
}
