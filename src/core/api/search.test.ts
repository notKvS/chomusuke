import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProviderRegistry } from '../providers/registry.ts'
import type { CoreApiDeps } from './deps.ts'
import { createSearchApi } from './search.ts'

const searchApi = (registry: Partial<ProviderRegistry>, deviceCountry = '') =>
  createSearchApi({
    registry: registry as ProviderRegistry,
    torrents: {} as CoreApiDeps['torrents'],
    touchAlbum: async () => {},
    deviceCountry
  })

test('a new search cancels the previous one', async () => {
  let calls = 0
  const api = searchApi({
    // The first search waits until it is cancelled; later ones find nothing.
    search: (_query, signal) =>
      calls++ === 0
        ? new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
        : Promise.resolve({ sections: [] } as never)
  })
  const first = api.search('one')
  const second = api.search('two')
  assert.deepEqual(await first, { ok: false, error: 'Search was replaced by a newer one.' })
  assert.equal((await second).ok, true)
})

test('empty query is refused', async () => {
  const api = searchApi({
    search: () => assert.fail('an empty query must not reach the providers')
  })
  assert.deepEqual(await api.search('   '), { ok: false, error: 'Type a song, album or artist to search for.' })
})

test('exploreSources includes deviceCountry', async () => {
  const api = searchApi({ explore: () => ({ charts: [], canPlay: true }) }, 'in')
  assert.equal((await api.exploreSources()).deviceCountry, 'in')
})

test('Home’s row searches run two at a time, after the search box’s search', async () => {
  const started: string[] = []
  const finish = new Map<string, () => void>()
  const api = searchApi({
    search: (query: string) => {
      started.push(query)
      return new Promise(resolve => finish.set(query, () => resolve({ query, songs: [], sections: [] })))
    }
  })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const typed = api.search('typed')
  const rows = ['a', 'b', 'c'].map(query => api.searchShelf(query))
  await tick()
  assert.deepEqual(started, ['typed'], 'the rows wait for the typed search')

  finish.get('typed')?.()
  await typed
  await tick()
  assert.deepEqual(started, ['typed', 'a', 'b'])
  finish.get('a')?.()
  await tick()
  assert.deepEqual(started, ['typed', 'a', 'b', 'c'])
  finish.get('b')?.()
  finish.get('c')?.()
  assert.deepEqual(
    (await Promise.all(rows)).map(r => r.ok),
    [true, true, true]
  )
})
