import type { RatedSong } from '../../shared/types.ts'
import { isInfoHash, sanitizeSongRef } from '../song-ref.ts'
import type { CoreApi, CoreApiDeps } from './deps.ts'

export function createRatingsApi(
  deps: Pick<CoreApiDeps, 'torrents' | 'httpSource' | 'ratings'>
): Pick<CoreApi, 'getRatings' | 'rateTrack' | 'rateSong'> {
  const { torrents, ratings } = deps
  return {
    getRatings: async (): Promise<RatedSong[]> => ratings.list(),

    rateTrack: async (infoHash: unknown, key: unknown, rating: unknown): Promise<RatedSong[]> => {
      if (!isInfoHash(infoHash) || typeof key !== 'string' || (rating !== 0 && rating !== 1 && rating !== -1)) {
        return ratings.list()
      }
      if (rating === 0) await ratings.set({ infoHash, key }, 0)
      else {
        // Song details come from the loaded torrent, not from the UI.
        const info = torrents.songInfo(infoHash, key) ?? deps.httpSource?.songInfo(infoHash, key)
        if (info) await ratings.set(info, rating)
      }
      return ratings.list()
    },

    rateSong: async (rawSong: unknown, rating: unknown): Promise<RatedSong[]> => {
      const song = sanitizeSongRef(rawSong)
      if (!song || (rating !== 0 && rating !== 1 && rating !== -1)) return ratings.list()
      await ratings.set(song, rating)
      return ratings.list()
    }
  }
}
