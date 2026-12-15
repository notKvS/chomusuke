import type { SongInfo, TorrentSource } from '../../src/core/api/deps.ts'
import { logger } from '../../src/core/log.ts'
import type { TrackAnnotation } from '../../src/core/providers/types.ts'
import { SourceError } from '../../src/core/source.ts'
import { albumFromTorrent, type TorrentMeta } from '../../src/core/torrent-album.ts'
import type { Album, SourceHints } from '../../src/shared/types.ts'

const log = logger('torrents')

/** Tauri's `invoke`, narrowed to what the engine's commands take. */
export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>

interface EngineTorrent extends TorrentMeta {
  magnet: string
}

/** What `torrent_add` rejects with: `AddError` in mobile/src-tauri/src/engine.rs. */
type AddError = { kind: 'noPeers' } | { kind: 'unsafePaths' | 'invalid'; detail: string }

const isAddError = (err: unknown): err is AddError =>
  typeof err === 'object' && err !== null && ['noPeers', 'unsafePaths', 'invalid'].includes((err as AddError).kind)

/** The desktop's message for each way an add fails (src/main/engine.ts, src/core/torrent-album.ts). */
function addErrorMessage(err: unknown): string {
  if (isAddError(err) && err.kind === 'noPeers') {
    return 'No peers answered for this torrent. It may be dead — try another one.'
  }
  log.warn('the engine refused a torrent:', err)
  if (isAddError(err) && err.kind === 'unsafePaths') return 'This torrent contains unsafe file paths and was blocked.'
  return "That isn't a valid torrent."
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
      throw new SourceError(addErrorMessage(err))
    }
    const existing = this.loaded.get(meta.infoHash)
    if (existing) return existing.album
    let album: Album
    try {
      album = albumFromTorrent(meta, hints, this.mediaBaseUrl).album
    } catch (err) {
      // As on the desktop, a torrent that can't be played doesn't stay connected to its peers.
      log.warn(`${meta.infoHash} (“${meta.name}”) can't be played:`, err)
      await this.invoke('torrent_remove', { infoHash: meta.infoHash }).catch(e => log.warn('removing it failed:', e))
      throw err
    }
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
