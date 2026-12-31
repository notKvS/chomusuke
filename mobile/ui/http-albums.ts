import { HLS_MIME } from '../../src/core/hls.ts'
import { extensionOf, httpAlbum, httpSongInfo, MIME_BY_EXTENSION } from '../../src/core/http-album.ts'
import { logger } from '../../src/core/log.ts'
import type { HttpPlayable, HttpTrack, ResolvedTrack } from '../../src/core/providers/types.ts'
import { SourceError } from '../../src/core/source.ts'
import type { Album, SongRef } from '../../src/shared/types.ts'
import type { Invoke } from './torrents.ts'

const log = logger('http-albums')

const MAX_ALBUMS = 50

/** What `http_album` in the Rust engine accepts as a type: audio or image, never svg (it can carry script), or HLS. */
const acceptable = (mime: string | undefined): mime is string =>
  mime !== undefined && (mime === HLS_MIME || (/^(audio|image)\/[a-z0-9.+-]+$/.test(mime) && mime !== 'image/svg+xml'))

/** A plugin's mime may be upper case or carry parameters (`audio/mpeg; codecs=mp3`): reduce it to the bare type. */
const bareType = (mime: string | undefined): string | undefined => mime?.split(';')[0].trim().toLowerCase()

function mimeOf(track: Pick<HttpTrack, 'mime' | 'url'>, fallback: string): string {
  return [bareType(track.mime), MIME_BY_EXTENSION[extensionOf(track.url ?? '')]].find(acceptable) ?? fallback
}

/** Finds the file of a track that came with a `ref` (see HttpTrack), from the provider that listed it. */
export type ResolveTrack = (provider: string, ref: string) => Promise<ResolvedTrack>

interface Loaded {
  album: Album
  origin: HttpPlayable['origin']
  tracks: HttpTrack[]
  /** Tracks with a `ref` whose file is being looked up, by index */
  resolving: Map<number, Promise<boolean>>
}

/**
 * The phone's http albums (stream plugins): the Rust engine proxies each track from its https URL, with the plugin's
 * headers, to the player through the loopback server. Here the album is kept, to rate and find its songs again, and to
 * look up the file of a track that came with a `ref` when the engine asks for it (see `resolve`).
 */
export class PhoneHttpSource {
  private readonly invoke: Invoke
  private readonly baseUrl: string
  private readonly resolveTrack?: ResolveTrack
  private readonly albums = new Map<string, Loaded>()

  constructor(invoke: Invoke, baseUrl: string, resolveTrack?: ResolveTrack) {
    this.invoke = invoke
    this.baseUrl = baseUrl
    this.resolveTrack = resolveTrack
  }

  async load(playable: HttpPlayable): Promise<Album> {
    const { album, files } = httpAlbum(playable, this.baseUrl)
    const tracks = playable.tracks.length
    try {
      await this.invoke('http_album', {
        id: playable.id,
        // The cover is the file after the tracks.
        // A track with a `ref` goes without its link: the engine asks for it when it is played.
        files: files.map((track, index) => ({
          url: track.url ?? '',
          headers: Object.entries(track.headers ?? {}),
          mime: mimeOf(track, index < tracks ? 'audio/mpeg' : 'image/jpeg')
        }))
      })
    } catch (err) {
      log.warn(`the engine refused the album “${playable.title}”:`, err)
      throw new SourceError('The phone couldn’t get this source ready to play.')
    }
    this.albums.delete(playable.id)
    this.albums.set(playable.id, { album, origin: playable.origin, tracks: playable.tracks, resolving: new Map() })
    if (this.albums.size > MAX_ALBUMS) {
      const oldest = this.albums.keys().next().value
      if (oldest !== undefined) this.albums.delete(oldest)
    }
    return album
  }

  /**
   * The engine asks for the file of track `index` (it came with a `ref`): looks it up and hands it over, or tells the
   * engine it couldn't. The next track's file is looked up right after, so moving on doesn't wait.
   */
  async resolve(id: string, index: number): Promise<void> {
    const loaded = this.albums.get(id)
    if (!loaded) return
    if (!(await this.lookUp(id, loaded, index))) await this.send(id, index, null)
    void this.lookUp(id, loaded, index + 1)
  }

  /**
   * Looks up a track's file and hands it to the engine; false when it couldn't be found. A lookup already running is
   * joined; a finished one isn't kept, since the engine only asks for a file it doesn't have.
   */
  private lookUp(id: string, loaded: Loaded, index: number): Promise<boolean> {
    const ref = loaded.tracks[index]?.ref
    if (!ref) return Promise.resolve(true)
    const known = loaded.resolving.get(index)
    if (known) return known
    // Started on the next tick, so it is in `resolving` before it can finish and take itself out.
    const looking = Promise.resolve().then(async () => {
      try {
        if (!this.resolveTrack) throw new SourceError('That track can’t be found any more.')
        const file = await this.resolveTrack(loaded.origin.provider, ref)
        await this.send(id, index, {
          url: file.url,
          headers: Object.entries(file.headers ?? {}),
          mime: mimeOf(file, 'audio/mpeg')
        })
        return true
      } catch (err) {
        log.warn(`couldn’t find the file of track ${index} of “${loaded.album.title}”:`, err)
        return false
      } finally {
        loaded.resolving.delete(index)
      }
    })
    loaded.resolving.set(index, looking)
    return looking
  }

  private send(id: string, index: number, file: { url: string; headers: [string, string][]; mime: string } | null) {
    return this.invoke('http_track', { id, index, file }).catch(err =>
      log.warn(`the engine refused the file of track ${index}:`, err)
    )
  }

  songInfo(infoHash: string, key: string): Omit<SongRef, 'id' | 'fingerprint'> | undefined {
    const loaded = this.albums.get(infoHash)
    return loaded && httpSongInfo(loaded.album, loaded.origin, key)
  }
}
