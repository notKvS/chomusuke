import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Playlist } from '../../shared/types.ts'
import type { PlaylistStore } from '../playlists.ts'
import type { CoreApiDeps } from './deps.ts'
import { createPlaylistsApi } from './playlists.ts'

test('create answers with the list and the new id', async () => {
  const saved: Playlist[] = []
  const api = createPlaylistsApi({
    torrents: {} as CoreApiDeps['torrents'],
    playlists: {
      create: async (name: unknown) => {
        const playlist = { id: 'p1', name: String(name), createdAt: '', updatedAt: '', songs: [] }
        saved.push(playlist)
        return playlist
      },
      list: () => [...saved]
    } as Partial<PlaylistStore> as PlaylistStore
  })
  assert.deepEqual(await api.createPlaylist('Road trip'), {
    playlists: [{ id: 'p1', name: 'Road trip', createdAt: '', updatedAt: '', songs: [] }],
    id: 'p1'
  })
})
