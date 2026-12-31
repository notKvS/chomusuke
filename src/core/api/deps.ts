import type { Album, ChomusukeApi, SongRef, SourceHints } from '../../shared/types.ts'
import type { ArtistLookup } from '../genres.ts'
import type { PlayHistory } from '../history.ts'
import type { PlaylistStore } from '../playlists.ts'
import type { ProviderRegistry } from '../providers/registry.ts'
import type { ProviderSettingsStore } from '../providers/settings.ts'
import type { HttpPlayable, TrackAnnotation } from '../providers/types.ts'
import type { RatingsStore } from '../ratings.ts'
import type { RecentAlbums } from '../recent.ts'
import type { SimilarSongs } from '../similar.ts'

export interface SongInfo {
  infoHash: string
  key: string
  title: string
  artist?: string
  album: string
  duration?: number
  magnet: string
}

export interface TorrentSource {
  load(torrent: string | Uint8Array, hints?: SourceHints): Promise<Album>
  annotate(infoHash: string, info: Map<string, TrackAnnotation>): Album | undefined
  songInfo(infoHash: string, key: string): SongInfo | undefined
}

/** What the player's API works with; each platform builds its own. */
export interface CoreApiDeps {
  torrents: TorrentSource
  /** Albums of plain https tracks (stream plugins). */
  httpSource?: {
    load(p: HttpPlayable): Promise<Album>
    /** An http song has no magnet: it is found again through its plugin (`http`). */
    songInfo(infoHash: string, key: string): Omit<SongRef, 'id' | 'fingerprint'> | undefined
  }
  registry: ProviderRegistry
  settings: ProviderSettingsStore
  ratings: RatingsStore
  playlists: PlaylistStore
  history: PlayHistory
  recent: RecentAlbums
  artistInfo: ArtistLookup
  similarSongs: SimilarSongs
  /** Builds the providers from the enabled settings (plugins need the desktop runtime). */
  rebuildProviders(): void
  /** An opened album counts as played (desktop library eviction); no-op on the phone. */
  touchAlbum(infoHash: string): Promise<void>
  userAgent: string
  /** The device's two-letter country, lower case; "" when unknown. */
  deviceCountry: string
}

export type CoreApi = Pick<
  ChomusukeApi,
  | 'loadSource'
  | 'openSong'
  | 'getSongRef'
  | 'search'
  | 'searchShelf'
  | 'searchMore'
  | 'openResult'
  | 'exploreSources'
  | 'browse'
  | 'recordPlay'
  | 'getHistorySize'
  | 'clearHistory'
  | 'getRecentAlbums'
  | 'rememberAlbum'
  | 'getHomeShelves'
  | 'getSimilarSongs'
  | 'getRadioSongs'
  | 'getRatings'
  | 'rateTrack'
  | 'rateSong'
  | 'getPlaylists'
  | 'createPlaylist'
  | 'renamePlaylist'
  | 'deletePlaylist'
  | 'addToPlaylist'
  | 'addSongsToPlaylist'
  | 'removeFromPlaylist'
  | 'moveInPlaylist'
  | 'getLyrics'
  | 'listProviders'
  | 'saveTorznab'
  | 'testTorznab'
  | 'setProviderEnabled'
  | 'removeProvider'
  | 'reorderProviders'
>
