import type { Playlist } from '../../shared/types.ts'
import { logger } from '../log.ts'
import { PlaylistError } from '../playlists.ts'
import { isInfoHash } from '../song-ref.ts'
import type { CoreApi, CoreApiDeps } from './deps.ts'

const log = logger('playlists')

/** User playlists. */
export function createPlaylistsApi(
  deps: Pick<CoreApiDeps, 'torrents' | 'httpSource' | 'playlists'>
): Pick<
  CoreApi,
  | 'getPlaylists'
  | 'createPlaylist'
  | 'renamePlaylist'
  | 'deletePlaylist'
  | 'addToPlaylist'
  | 'addSongsToPlaylist'
  | 'removeFromPlaylist'
  | 'moveInPlaylist'
> {
  const { torrents, playlists } = deps
  // Playlists: every handler answers with the full list, so the UI always shows what's saved.
  const playlistCall = (work: () => Promise<unknown>) => async (): Promise<Playlist[]> => {
    try {
      await work()
    } catch (err) {
      if (!(err instanceof PlaylistError)) log.error(err)
    }
    return playlists.list()
  }

  return {
    getPlaylists: async (): Promise<Playlist[]> => playlists.list(),

    createPlaylist: async (name: unknown) => {
      try {
        const playlist = await playlists.create(name)
        return { playlists: playlists.list(), id: playlist.id }
      } catch (err) {
        return {
          playlists: playlists.list(),
          error: err instanceof PlaylistError ? err.message : 'Couldn’t create it.'
        }
      }
    },

    renamePlaylist: (id: unknown, name: unknown) => playlistCall(() => playlists.rename(id, name))(),

    deletePlaylist: (id: unknown) => playlistCall(() => playlists.remove(id))(),

    addToPlaylist: (id: unknown, infoHash: unknown, key: unknown) =>
      playlistCall(async () => {
        // Song details come from the loaded torrent, not from the UI.
        const info =
          isInfoHash(infoHash) && typeof key === 'string'
            ? (torrents.songInfo(infoHash, key) ?? deps.httpSource?.songInfo(infoHash, key))
            : undefined
        if (info) await playlists.add(id, [info])
      })(),

    // Known songs (from the liked list or another playlist); re-validated like a backup entry.
    addSongsToPlaylist: (id: unknown, songs: unknown) =>
      playlistCall(() => playlists.add(id, Array.isArray(songs) ? songs.slice(0, 5000) : []))(),

    removeFromPlaylist: (id: unknown, songId: unknown) => playlistCall(() => playlists.removeSong(id, songId))(),

    moveInPlaylist: (id: unknown, from: unknown, to: unknown) => playlistCall(() => playlists.move(id, from, to))()
  }
}
