import { lookup } from 'node:dns/promises'
import { Readable } from 'node:stream'
import { HLS_MIME, type HlsPlaylist, isHlsType, parseHlsPlaylist, pieceMime, rewriteHlsPlaylist } from '../core/hls.ts'
import { extensionOf, httpAlbum, httpSongInfo, MIME_BY_EXTENSION } from '../core/http-album.ts'
import { isPrivateHost } from '../core/net.ts'
import type { HttpPlayable, HttpTrack, ResolvedTrack } from '../core/providers/types.ts'
import { SourceError } from '../core/source.ts'
import type { Album, SongRef } from '../shared/types.ts'
import { logger } from './log.ts'
import type { StreamableFile } from './stream-server.ts'

const log = logger('http-source')

/** A track's file; one with a `ref` has it once resolveEntry has looked it up. */
function fileUrl(track: HttpTrack): string {
  if (!track.url) throw new SourceError('That track’s file hasn’t been found.')
  return track.url
}

const MAX_ALBUMS = 50
const MAX_REDIRECTS = 5
/** How long what we learned about a file (its length, where its redirect led) is trusted. */
const PROBE_TTL_MS = 10 * 60_000
/** Waiting for the server to start answering; the body itself can take as long as the song plays. */
const HEADERS_TIMEOUT_MS = 20_000
/** A playlist bigger than this is refused while it is still being read. */
const MAX_PLAYLIST_BYTES = 1_048_576

export interface HttpSourceOptions {
  /** Tests only: allow plain http and private addresses, and skip the DNS check. */
  allowPrivate?: boolean
  /** Finds the file of a track that came with a `ref` (see HttpTrack), from the provider that listed it. */
  resolveTrack?: (provider: string, ref: string) => Promise<ResolvedTrack>
}

interface Probe {
  at: number
  /** Where the request ended up after redirects */
  url: string
  length: number
  mime: string
  /** The upstream honours Range; otherwise we fetch from the start and skip bytes */
  rangeable: boolean
}

/** An HLS playlist as fetched and parsed; pieces are proxied like audio files, each with an Entry of its own. */
interface Playlist {
  at: number
  playlist: HlsPlaylist
  /** Where the playlist came from (after redirects): pieces on other origins don't get the track's sign-in details */
  origin: string
  /** Piece 0 is the EXT-X-MAP (the init segment), whatever its file extension says */
  mapFirst: boolean
  text: Buffer
  pieces: Map<number, Entry>
}

interface Entry {
  track: HttpTrack
  probe?: Probe
  /** The type to serve instead of the upstream's (HLS pieces) */
  mime?: string
  /** The upstream answers with an HLS playlist rather than audio */
  hls?: boolean
  playlist?: Playlist
  /** Learns a stale link again before a read is retried (HLS pieces: from the playlist; tracks with a `ref`: from it) */
  refresh?: () => Promise<void>
  /** A track with a `ref` whose file is being looked up */
  resolving?: Promise<void>
}

interface Loaded {
  album: Album
  entries: Entry[]
  origin: HttpPlayable['origin']
}

/**
 * Plays http albums: tracks that are plain https audio files (a plugin found the URLs). The player's <audio>
 * element asks the loopback stream server for a track; this proxies the request to the upstream with the same Range,
 * so playback starts as soon as the first bytes arrive and seeking fetches from the new position.
 *
 * Only public https hosts are contacted, every redirect hop included, and redirects can't carry cookies elsewhere.
 */
export class HttpSource {
  private readonly albums = new Map<string, Loaded>()
  private readonly mediaBaseUrl: string
  private readonly allowPrivate: boolean
  private readonly resolveTrack?: HttpSourceOptions['resolveTrack']

  constructor(mediaBaseUrl: string, options: HttpSourceOptions = {}) {
    this.mediaBaseUrl = mediaBaseUrl
    this.allowPrivate = options.allowPrivate === true
    this.resolveTrack = options.resolveTrack
  }

  has(infoHash: string): boolean {
    return this.albums.has(infoHash)
  }

  /** Opens an album (nothing is fetched until a track is played). */
  load(playable: HttpPlayable): Album {
    const { album, files } = httpAlbum(playable, this.mediaBaseUrl)
    const loaded: Loaded = { album, entries: files.map(track => ({ track })), origin: playable.origin }
    // A file looked up later can go stale like any signed link: then it is looked up again.
    loaded.entries.forEach((entry, index) => {
      if (entry.track.ref) entry.refresh = () => this.resolveEntry(loaded, index, true)
    })
    this.albums.delete(playable.id)
    this.albums.set(playable.id, loaded)
    if (this.albums.size > MAX_ALBUMS) {
      const oldest = this.albums.keys().next().value
      if (oldest !== undefined) this.albums.delete(oldest)
    }
    log.info(`opened “${album.title}”: ${album.tracks.length} track(s)`)
    return album
  }

  songInfo(infoHash: string, key: string): Omit<SongRef, 'id' | 'fingerprint'> | undefined {
    const loaded = this.albums.get(infoHash)
    return loaded && httpSongInfo(loaded.album, loaded.origin, key)
  }

  /**
   * The stream server's lookup for a media URL of an http album. An HLS track is served as its rewritten playlist, and
   * `part` asks for one of the playlist's pieces.
   */
  async resolveFile(infoHash: string, fileIndex: number, part?: number): Promise<StreamableFile | undefined> {
    const loaded = this.albums.get(infoHash)
    const entry = loaded?.entries[fileIndex]
    if (!loaded || !entry) return undefined
    if (!entry.track.url) {
      await this.resolveEntry(loaded, fileIndex)
      // The next track is likely to play next: its file is looked up now, so moving on doesn't wait.
      void this.resolveEntry(loaded, fileIndex + 1).catch(() => {})
    }
    const what = `${infoHash}/${fileIndex}${part === undefined ? '' : `/${part}`}`
    if (entry.track.mime !== HLS_MIME && !entry.hls) {
      if (part !== undefined) return undefined
      const probe = await this.probe(entry, what)
      if (!entry.hls) return this.fileOf(entry, what, probe)
    }
    const playlist = await this.playlistOf(entry, infoHash, fileIndex)
    if (part === undefined) {
      return {
        length: playlist.text.length,
        mime: HLS_MIME,
        createReadStream: (start, end) => Readable.from([playlist.text.subarray(start, end + 1)])
      }
    }
    const url = playlist.playlist.pieces[part]
    if (url === undefined) return undefined
    let piece = playlist.pieces.get(part)
    if (!piece) {
      const created: Entry = {
        track: { title: entry.track.title, url, headers: this.pieceHeaders(entry.track, url, playlist.origin) },
        mime: part === 0 && playlist.mapFirst ? 'audio/mp4' : pieceMime(url),
        refresh: async () => {
          const fresh = await this.playlistOf(entry, infoHash, fileIndex, true)
          const next = fresh.playlist.pieces[part] ?? url
          created.track = {
            ...created.track,
            url: next,
            headers: this.pieceHeaders(entry.track, next, fresh.origin)
          }
        }
      }
      piece = created
      playlist.pieces.set(part, piece)
    }
    return this.fileOf(piece, what, await this.probe(piece, what))
  }

  /**
   * The track's headers for a piece; Cookie and Authorization only go to a piece on the origin of both the track and
   * the playlist.
   */
  private pieceHeaders(track: HttpTrack, pieceUrl: string, playlistOrigin: string): Record<string, string> | undefined {
    const { headers } = track
    const origin = new URL(pieceUrl).origin
    if (!headers || (origin === playlistOrigin && origin === new URL(fileUrl(track)).origin)) return headers
    return Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(cookie|authorization)$/i.test(name)))
  }

  private fileOf(entry: Entry, what: string, probe: Probe): StreamableFile {
    return {
      length: probe.length,
      mime: probe.mime,
      createReadStream: (start, end) => Readable.from(this.read(entry, what, start, end))
    }
  }

  /** Tests only: puts a playlist in place as if the track's URL had served it. */
  seedPlaylist(infoHash: string, fileIndex: number, text: string, playlistUrl: string): void {
    const entry = this.albums.get(infoHash)?.entries[fileIndex]
    if (entry) entry.playlist = this.cachePlaylist(text, playlistUrl, `${this.mediaBaseUrl}/${infoHash}/${fileIndex}`)
  }

  /** The track's playlist: the cached one while it is fresh, otherwise (or when `force`d) fetched again. */
  private async playlistOf(entry: Entry, infoHash: string, fileIndex: number, force = false): Promise<Playlist> {
    if (!force && entry.playlist && Date.now() - entry.playlist.at < PROBE_TTL_MS) return entry.playlist
    const { res, url } = await this.request(fileUrl(entry.track), entry.track.headers, undefined)
    let text: string
    try {
      if (!res.ok) throw new SourceError(`The source didn’t give the stream (HTTP ${res.status}).`)
      text = await this.readPlaylist(res)
    } finally {
      await res.body?.cancel().catch(() => {})
    }
    entry.playlist = this.cachePlaylist(text, url, `${this.mediaBaseUrl}/${infoHash}/${fileIndex}`)
    log.debug(`${infoHash}/${fileIndex}: playlist of ${entry.playlist.playlist.pieces.length} piece(s)`)
    return entry.playlist
  }

  /** Parses a playlist and rewrites its pieces to `${served}/<n>` on the stream server. */
  private cachePlaylist(text: string, playlistUrl: string, served: string): Playlist {
    const playlist = parseHlsPlaylist(text, playlistUrl)
    return {
      at: Date.now(),
      playlist,
      origin: new URL(playlistUrl).origin,
      mapFirst: playlist.lines.some(line => line.trim().startsWith('#EXT-X-MAP:')),
      text: Buffer.from(rewriteHlsPlaylist(playlist, n => `${served}/${n}`)),
      pieces: new Map()
    }
  }

  /** Asks the upstream for the first byte: gives the file's length (and shows early if the link is dead). */
  private async probe(entry: Entry, what: string): Promise<Probe> {
    if (entry.probe && Date.now() - entry.probe.at < PROBE_TTL_MS) return entry.probe
    const { track } = entry
    const { res, url } = await this.request(fileUrl(track), track.headers, 'bytes=0-0')
    try {
      if (!res.ok) {
        throw new SourceError(`The source didn’t give the audio (HTTP ${res.status}).`)
      }
      if (!entry.mime && (await this.isPlaylist(res))) {
        entry.hls = true
        return { at: Date.now(), url, length: 0, mime: HLS_MIME, rangeable: false }
      }
      const rangeable = res.status === 206
      let length: number
      if (rangeable) {
        const total = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1]
        length = total ? Number(total) : Number.NaN
      } else {
        length = Number(res.headers.get('content-length'))
      }
      if (!Number.isFinite(length) || length <= 0) {
        throw new SourceError('That source can’t be streamed: the server doesn’t say how long the file is.')
      }
      const probe: Probe = { at: Date.now(), url, length, mime: entry.mime ?? this.mimeOf(track, res), rangeable }
      entry.probe = probe
      log.debug(`${what}: ${length} bytes, ${probe.mime}${rangeable ? '' : ', no Range support'}`)
      return probe
    } finally {
      await res.body?.cancel().catch(() => {})
    }
  }

  /** Whether the answer is an HLS playlist: it says so, or it is a plain 200 whose body starts like one. */
  private async isPlaylist(res: Response): Promise<boolean> {
    const type = res.headers.get('content-type')
    if (isHlsType(type)) return true
    if (res.status !== 200 || !res.body || /^(audio|image)\//i.test(type ?? '')) return false
    const reader = res.body.getReader()
    let head = ''
    try {
      while (head.length < 7) {
        const { done, value } = await reader.read()
        if (done) break
        head += Buffer.from(value).toString('latin1')
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
    return head.startsWith('#EXTM3U')
  }

  /** The playlist text; a body over the cap is refused as it comes in, before it is all in memory. */
  private async readPlaylist(res: Response): Promise<string> {
    const tooBig = new SourceError('That stream playlist is too big.')
    if (Number(res.headers.get('content-length')) > MAX_PLAYLIST_BYTES) throw tooBig
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
      total += chunk.length
      if (total > MAX_PLAYLIST_BYTES) throw tooBig
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private mimeOf(track: HttpTrack, res: Response): string {
    const served = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? ''
    // Only audio and image types are passed on (the cover is an image): never html or script from a server.
    if (/^(audio|image)\/[a-z0-9.+-]+$/.test(served) && served !== 'image/svg+xml') return served
    return track.mime ?? MIME_BY_EXTENSION[extensionOf(track.url ?? '')] ?? 'audio/mpeg'
  }

  /**
   * Looks up the file of a track that came with a `ref` (once at a time; `force` looks it up again, for a stale link).
   * Anything else is left alone.
   */
  private resolveEntry(loaded: Loaded, index: number, force = false): Promise<void> {
    const entry = loaded.entries[index]
    const ref = entry?.track.ref
    if (!ref || (entry.track.url && !force)) return Promise.resolve()
    if (entry.resolving) return entry.resolving
    const resolveTrack = this.resolveTrack
    if (!resolveTrack) return Promise.reject(new SourceError('That track can’t be found any more.'))
    const resolving = resolveTrack(loaded.origin.provider, ref)
      .then(file => {
        entry.track = { ...entry.track, url: file.url, headers: file.headers, mime: file.mime ?? entry.track.mime }
        entry.probe = undefined
        log.debug(`${loaded.album.infoHash}/${index}: found its file`)
      })
      .finally(() => {
        entry.resolving = undefined
      })
    entry.resolving = resolving
    return resolving
  }

  /** The bytes `start`..`end` (inclusive) of a track. */
  private async *read(
    entry: Entry,
    what: string,
    start: number,
    end: number,
    retried = false
  ): AsyncGenerator<Uint8Array> {
    const probe = await this.probe(entry, what)
    const { res } = await this.request(
      probe.url,
      entry.track.headers,
      probe.rangeable ? `bytes=${start}-${end}` : undefined
    )
    // A link that has gone stale (signed URLs expire): learn it again from the original once.
    if (!retried && (res.status === 403 || res.status === 404 || res.status === 410)) {
      log.warn(`${what}: the upstream answered ${res.status}; looking the file up again`)
      await res.body?.cancel().catch(() => {})
      entry.probe = undefined
      await entry.refresh?.()
      yield* this.read(entry, what, start, end, true)
      return
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {})
      throw new SourceError(`The source stopped sending the audio (HTTP ${res.status}).`)
    }
    // A server that ignored the Range header sends the whole file: skip up to `start`.
    let skip = res.status === 200 ? start : 0
    let remaining = end - start + 1
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (skip >= chunk.length) {
        skip -= chunk.length
        continue
      }
      const part = skip > 0 ? chunk.subarray(skip) : chunk
      skip = 0
      // Stop at `end` even if the upstream sends more (it ignored the Range); leaving the loop cancels the download.
      if (part.length >= remaining) {
        yield part.subarray(0, remaining)
        return
      }
      remaining -= part.length
      yield part
    }
  }

  /** One GET that follows redirects by hand, so every hop is checked. */
  private async request(
    rawUrl: string,
    headers: Record<string, string> | undefined,
    range: string | undefined
  ): Promise<{ res: Response; url: string }> {
    let current = new URL(rawUrl)
    let sent = { ...headers }
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await this.assertAllowed(current)
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('timed out')), HEADERS_TIMEOUT_MS)
      let res: Response
      try {
        res = await fetch(current, {
          headers: { ...sent, ...(range ? { Range: range } : {}) },
          redirect: 'manual',
          signal: controller.signal
        })
      } catch (err) {
        log.warn(`couldn’t reach ${current.host}:`, err)
        throw new SourceError('Couldn’t reach the source’s server.')
      } finally {
        clearTimeout(timer)
      }
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
      if (!location) return { res, url: current.toString() }
      await res.body?.cancel().catch(() => {})
      const next = new URL(location, current)
      // Sign-in details stay with the host they were meant for.
      if (next.origin !== current.origin) {
        sent = Object.fromEntries(Object.entries(sent).filter(([name]) => !/^(cookie|authorization)$/i.test(name)))
      }
      current = next
    }
    throw new SourceError('The source redirected too many times.')
  }

  /** https, no odd port, and a public address: what the hostname says and what it resolves to. */
  private async assertAllowed(url: URL): Promise<void> {
    if (this.allowPrivate) return
    if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) {
      throw new SourceError('The source used a link that isn’t allowed.')
    }
    if (isPrivateHost(url.hostname)) throw new SourceError('The source pointed at a private address.')
    let addresses: Array<{ address: string }>
    try {
      addresses = await lookup(url.hostname, { all: true })
    } catch {
      throw new SourceError('Couldn’t find the source’s server.')
    }
    if (addresses.some(({ address }) => isPrivateHost(address) || address === '::' || address.startsWith('0.'))) {
      throw new SourceError('The source pointed at a private address.')
    }
  }
}
