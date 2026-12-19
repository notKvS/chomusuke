import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PlayHistory } from '../history.ts'
import type { ProviderRegistry } from '../providers/registry.ts'
import type { RatingsStore } from '../ratings.ts'
import { createHomeApi } from './home.ts'

test('similar songs refuse a non-MBID', async () => {
  const api = createHomeApi({
    history: {} as PlayHistory,
    ratings: {} as RatingsStore,
    registry: {} as ProviderRegistry,
    artistInfo: () => assert.fail('no artist is looked up'),
    similarSongs: () => assert.fail('ListenBrainz is not asked')
  })
  assert.deepEqual(await api.getSimilarSongs('not-an-mbid'), [])
})
