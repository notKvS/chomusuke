import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlayHistory } from '../history.ts'
import type { ProviderRegistry } from '../providers/registry.ts'
import type { RatingsStore } from '../ratings.ts'
import type { RecentAlbums } from '../recent.ts'
import type { TorrentSource } from './deps.ts'
import { createHomeApi } from './home.ts'

test('similar songs refuse a non-MBID', async () => {
  const api = createHomeApi({
    history: {} as PlayHistory,
    recent: {} as RecentAlbums,
    torrents: {} as TorrentSource,
    ratings: {} as RatingsStore,
    registry: {} as ProviderRegistry,
    artistInfo: () => assert.fail('no artist is looked up'),
    similarSongs: () => assert.fail('ListenBrainz is not asked')
  })
  assert.deepEqual(await api.getSimilarSongs('not-an-mbid'), [])
})

test('an album is remembered with how to reopen it from the loaded torrent, not from the UI', async () => {
  const remembered: unknown[] = []
  const infoHash = 'a'.repeat(40)
  const magnet = `magnet:?xt=urn:btih:${infoHash}`
  const api = createHomeApi({
    history: {} as PlayHistory,
    recent: { remember: async (album: unknown) => void remembered.push(album) } as unknown as RecentAlbums,
    torrents: {
      songInfo: (hash: string, key: string) =>
        hash === infoHash ? { infoHash, key, title: 'Song', album: 'Album', magnet } : undefined
    } as TorrentSource,
    ratings: {} as RatingsStore,
    registry: {} as ProviderRegistry,
    artistInfo: () => assert.fail('no artist is looked up'),
    similarSongs: () => assert.fail('ListenBrainz is not asked')
  })
  await api.rememberAlbum(infoHash, 'k', { title: 'Album', single: false })
  await api.rememberAlbum('b'.repeat(40), 'k', { title: 'Not loaded', single: false })
  assert.deepEqual(remembered, [
    { title: 'Album', single: false, song: { infoHash, key: 'k', title: 'Song', album: 'Album', magnet } }
  ])
})
