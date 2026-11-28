import type { SongInfo, TorrentSource } from '../../src/core/api/deps.ts'
import type { TrackAnnotation } from '../../src/core/providers/types.ts'
import { SourceError } from '../../src/core/source.ts'
import { albumFromTorrent, type TorrentMeta } from '../../src/core/torrent-album.ts'
import type { Album, SourceHints } from '../../src/shared/types.ts'

/** Tauri's `invoke`, narrowed to what the engine's commands take. */
export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

interface EngineTorrent extends TorrentMeta {
  magnet: string
}

/** The albums of the Rust (rqbit) engine; the engine serves their files itself, so only the album is kept here. */
export class PhoneTorrents implements TorrentSource {
  private readonly invoke: Invoke
  private readonly mediaBaseUrl: string
  private readonly loaded = new Map<string, { album: Album; magnet: string }>()

  constructor(invoke: Invoke, mediaBaseUrl: string) {
    this.invoke = invoke
    this.mediaBaseUrl = mediaBaseUrl
  }

  async load(torrent: string | Uint8Array, hints: SourceHints = {}): Promise<Album> {
    // Rust's Vec<u8> only deserializes from a plain array, not from Tauri's Uint8Array encoding.
    const source = typeof torrent === 'string' ? { magnet: torrent } : { torrent: Array.from(torrent) }
    let meta: EngineTorrent
    try {
      meta = await this.invoke<EngineTorrent>('torrent_add', { source })
    } catch (err) {
      throw new SourceError(typeof err === 'string' ? err : "That isn't a valid torrent.")
    }
    const existing = this.loaded.get(meta.infoHash)
    if (existing) return existing.album
    const { album } = albumFromTorrent(meta, hints, this.mediaBaseUrl)
    this.loaded.set(meta.infoHash, { album, magnet: meta.magnet })
    return album
  }

  annotate(infoHash: string, info: Map<string, TrackAnnotation>): Album | undefined {
    const entry = this.loaded.get(infoHash)
    if (!entry) return undefined
    entry.album = {
      ...entry.album,
      tracks: entry.album.tracks.map(track => {
        const extra = info.get(track.key)
        if (!extra) return track
        return {
          ...track,
          title: extra.title ?? track.title,
          artist: extra.artist ?? track.artist,
          trackNo: extra.trackNo ?? track.trackNo,
          duration: extra.duration ?? track.duration
        }
      })
    }
    return entry.album
  }

  songInfo(infoHash: string, key: string): SongInfo | undefined {
    const entry = this.loaded.get(infoHash)
    const track = entry?.album.tracks.find(t => t.key === key)
    if (!entry || !track) return undefined
    return {
      infoHash,
      key,
      title: track.title,
      artist: track.artist,
      album: entry.album.title,
      duration: track.duration,
      magnet: entry.magnet
    }
  }
}
