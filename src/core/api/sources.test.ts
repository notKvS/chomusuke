import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Album } from '../../shared/types.ts'
import type { ProviderRegistry } from '../providers/registry.ts'
import { SourceError } from '../source.ts'
import type { SongInfo, TorrentSource } from './deps.ts'
import { createSourcesApi } from './sources.ts'

const HASH = 'a'.repeat(40)
const MAGNET = `magnet:?xt=urn:btih:${HASH}`
const ALBUM: Album = { infoHash: HASH, title: 'Album', tracks: [], totalSize: 0 }

const sourcesApi = (
  load: TorrentSource['load'],
  touched: string[] = [],
  songInfo: TorrentSource['songInfo'] = () => undefined
) =>
  createSourcesApi({
    torrents: { load, annotate: () => undefined, songInfo },
    registry: {} as ProviderRegistry,
    touchAlbum: async infoHash => {
      touched.push(infoHash)
    }
  })

test('magnet loads go to the torrent source with cleaned hints', async () => {
  const loads: unknown[] = []
  const touched: string[] = []
  const api = sourcesApi(async (torrent, hints) => {
    loads.push([torrent, hints])
    return ALBUM
  }, touched)
  assert.deepEqual(await api.loadSource(MAGNET, { title: '  x  ' }), { ok: true, album: ALBUM })
  assert.deepEqual(loads, [[MAGNET, { title: 'x', artist: undefined }]])
  assert.deepEqual(touched, [HASH])
})

test('a SourceError becomes { ok: false }', async () => {
  const api = sourcesApi(async () => {
    throw new SourceError('No audio files in that torrent.')
  })
  assert.deepEqual(await api.loadSource(MAGNET), { ok: false, error: 'No audio files in that torrent.' })
})

test('a loaded track becomes a validated reusable song reference', async () => {
  const info: SongInfo = {
    infoHash: HASH,
    key: '01-song',
    title: ' Song ',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
    magnet: MAGNET
  }
  const api = sourcesApi(
    async () => ALBUM,
    [],
    (infoHash, key) => (infoHash === HASH && key === info.key ? info : undefined)
  )
  assert.deepEqual(await api.getSongRef(HASH, info.key), {
    id: `${HASH}:${info.key}`,
    infoHash: HASH,
    key: info.key,
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    duration: 180,
    fingerprint: 'artist|song',
    magnet: MAGNET
  })
  assert.equal(await api.getSongRef(HASH, 'missing'), null)
})
