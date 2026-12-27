import { songFingerprint } from '../../shared/fingerprint.ts'
import type { HomeShelf, SearchAlbum } from '../../shared/types.ts'
import { MBID } from '../genres.ts'
import { leadArtist, sanitizePlay } from '../history.ts'
import { ARTIST_SHELVES, planHome } from '../home.ts'
import { pickSongs, type SimilarSong } from '../similar.ts'
import { isInfoHash, isRecord } from '../song-ref.ts'
import type { CoreApi, CoreApiDeps } from './deps.ts'

const GENRES_TIMEOUT_MS = 5000
/** Artists looked up on MusicBrainz: for the genre shelf, and the similar-artist shelves. */
const GENRE_ARTISTS = 2
const SIMILAR_TIMEOUT_MS = 20_000
const SIMILAR_SHELF_SIZE = 12
/** Songs the radio is offered at a time: it plays the first one a plugin can find. */
const RADIO_CANDIDATES = 4

export function createHomeApi(
  deps: Pick<
    CoreApiDeps,
    'history' | 'recent' | 'torrents' | 'httpSource' | 'ratings' | 'registry' | 'artistInfo' | 'similarSongs'
  >
): Pick<
  CoreApi,
  | 'recordPlay'
  | 'getHistorySize'
  | 'clearHistory'
  | 'getRecentAlbums'
  | 'rememberAlbum'
  | 'getHomeShelves'
  | 'getSimilarSongs'
  | 'getRadioSongs'
> {
  const { history, recent, torrents, ratings, registry, artistInfo, similarSongs } = deps

  /** Songs not worth suggesting: ones played lately, and rated ones (liked: you know it; disliked: you don't want it). */
  const knownSongs = (): Set<string> => {
    const known = history.fingerprints()
    for (const song of ratings.list()) {
      const key = song.fingerprint ?? songFingerprint(song.title, song.artist)
      if (key) known.add(key)
    }
    return known
  }

  const suggest = (songs: SimilarSong[], signal: AbortSignal): Promise<SearchAlbum[]> =>
    registry.suggest(
      songs.map(song => ({
        kind: 'song',
        title: song.title,
        artist: song.artist,
        album: song.album,
        artwork: song.artwork
      })),
      signal
    )

  return {
    recordPlay: async (raw: unknown) => {
      await history.record(raw)
    },

    getHistorySize: async (): Promise<number> => history.size,

    clearHistory: async (): Promise<void> => {
      await Promise.all([history.clear(), recent.clear()])
    },

    getRecentAlbums: async () => recent.list(),

    rememberAlbum: async (infoHash: unknown, key: unknown, info: unknown) => {
      // How to reopen it comes from the loaded torrent or plugin, not from the UI.
      const song =
        isInfoHash(infoHash) && typeof key === 'string'
          ? (torrents.songInfo(infoHash, key) ?? deps.httpSource?.songInfo(infoHash, key))
          : undefined
      if (song && isRecord(info)) await recent.remember({ ...info, song })
    },

    getHomeShelves: async (): Promise<HomeShelf[]> => {
      const artists = history.topArtists(Math.max(ARTIST_SHELVES, GENRE_ARTISTS))
      const signal = AbortSignal.timeout(GENRES_TIMEOUT_MS)
      const infos = await Promise.all(artists.slice(0, GENRE_ARTISTS).map(artist => artistInfo(artist, signal)))
      return planHome({
        artists,
        genres: infos.map(info => info.tags),
        mbids: infos.map(info => info.mbid),
        charts: registry.explore().charts,
        random: Math.random
      })
    },

    getSimilarSongs: async (artistMbid: unknown): Promise<SearchAlbum[]> => {
      if (typeof artistMbid !== 'string' || !MBID.test(artistMbid)) return []
      const signal = AbortSignal.timeout(SIMILAR_TIMEOUT_MS)
      const songs = pickSongs(await similarSongs(artistMbid, signal), {
        skip: knownSongs(),
        skipArtist: artistMbid,
        limit: SIMILAR_SHELF_SIZE
      })
      return suggest(songs, signal)
    },

    // What to play when the music runs out: songs you don't know yet by artists like the one of the song that ended.
    getRadioSongs: async (raw: unknown): Promise<SearchAlbum[]> => {
      const ended = sanitizePlay(raw)
      if (!ended?.artist) return []
      const signal = AbortSignal.timeout(SIMILAR_TIMEOUT_MS)
      const { mbid } = await artistInfo(leadArtist(ended.artist), signal)
      if (!mbid) return []
      const songs = pickSongs(await similarSongs(mbid, signal), {
        skip: knownSongs(),
        skipArtist: mbid,
        limit: RADIO_CANDIDATES
      })
      return suggest(songs, signal)
    }
  }
}
