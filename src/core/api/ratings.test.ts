import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RatingsStore } from '../ratings.ts'
import type { SongInfo } from './deps.ts'
import { createRatingsApi } from './ratings.ts'

const HASH = 'b'.repeat(40)

test('rating takes song details from the loaded torrent, not the caller', async () => {
  const info: SongInfo = {
    infoHash: HASH,
    key: '1-song',
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    duration: 200,
    magnet: `magnet:?xt=urn:btih:${HASH}`
  }
  const saved: unknown[] = []
  const api = createRatingsApi({
    torrents: {
      load: () => assert.fail('nothing is loaded to rate a track'),
      annotate: () => undefined,
      songInfo: (infoHash, key) => (infoHash === HASH && key === '1-song' ? info : undefined)
    },
    ratings: {
      set: async (song: unknown, rating: number) => {
        saved.push([song, rating])
      },
      list: () => []
    } as Partial<RatingsStore> as RatingsStore
  })
  assert.deepEqual(await api.rateTrack(HASH, '1-song', 1), [])
  assert.deepEqual(saved, [[info, 1]])

  const known = {
    id: `${HASH}:1-song`,
    ...info,
    fingerprint: 'artist|song'
  }
  assert.deepEqual(await api.rateSong(known, -1), [])
  assert.deepEqual(saved.at(-1), [known, -1])
})
