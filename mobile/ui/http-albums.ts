import { HLS_MIME } from '../../src/core/hls.ts'
import { extensionOf, httpAlbum, httpSongInfo, MIME_BY_EXTENSION } from '../../src/core/http-album.ts'
import { logger } from '../../src/core/log.ts'
import type { HttpPlayable, HttpTrack } from '../../src/core/providers/types.ts'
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

function mimeOf(track: HttpTrack, fallback: string): string {
  return [bareType(track.mime), MIME_BY_EXTENSION[extensionOf(track.url)]].find(acceptable) ?? fallback
}

/**
 * The phone's http albums (stream plugins): the Rust engine proxies each track from its https URL, with the plugin's
 * headers, to the player through the loopback server. Here only the album is kept, to rate and find its songs again.
 */
export class PhoneHttpSource {
  private readonly invoke: Invoke
  private readonly baseUrl: string
  private readonly albums = new Map<string, { album: Album; origin: HttpPlayable['origin'] }>()

  constructor(invoke: Invoke, baseUrl: string) {
    this.invoke = invoke
    this.baseUrl = baseUrl
  }

  async load(playable: HttpPlayable): Promise<Album> {
    const { album, files } = httpAlbum(playable, this.baseUrl)
    const tracks = playable.tracks.length
    try {
      await this.invoke('http_album', {
        id: playable.id,
        // The cover is the file after the tracks.
        files: files.map((track, index) => ({
          url: track.url,
          headers: Object.entries(track.headers ?? {}),
          mime: mimeOf(track, index < tracks ? 'audio/mpeg' : 'image/jpeg')
        }))
      })
    } catch (err) {
      log.warn(`the engine refused the album “${playable.title}”:`, err)
      throw new SourceError('The phone couldn’t get this source ready to play.')
    }
    this.albums.delete(playable.id)
    this.albums.set(playable.id, { album, origin: playable.origin })
    if (this.albums.size > MAX_ALBUMS) {
      const oldest = this.albums.keys().next().value
      if (oldest !== undefined) this.albums.delete(oldest)
    }
    return album
  }

  /** What's needed to rate a track and find it again later (the counterpart of PhoneTorrents.songInfo). */
  songInfo(infoHash: string, key: string): Omit<SongRef, 'id' | 'fingerprint'> | undefined {
    const loaded = this.albums.get(infoHash)
    return loaded && httpSongInfo(loaded.album, loaded.origin, key)
  }
}
