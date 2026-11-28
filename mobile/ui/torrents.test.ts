import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Invoke, PhoneTorrents } from './torrents.ts'

const BASE = 'http://127.0.0.1:4321/media/token'
const MAGNET = 'magnet:?xt=urn:btih:abc123&dn=Album'

const META = {
  infoHash: 'abc123',
  name: 'Album',
  pieceLength: 16_384,
  files: [
    { path: 'Album/01 - First.mp3', length: 100 },
    { path: 'Album/02 - Second.mp3', length: 200 }
  ],
  magnet: MAGNET
}

function fakeEngine() {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = []
  const invoke: Invoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args })
    return META as T
  }
  return { calls, torrents: new PhoneTorrents(invoke, BASE) }
}

test('load builds the album from the engine metadata', async () => {
  const { calls, torrents } = fakeEngine()

  const album = await torrents.load(MAGNET, { artist: 'Someone' })

  assert.deepEqual(calls, [{ cmd: 'torrent_add', args: { source: { magnet: MAGNET } } }])
  assert.equal(album.infoHash, 'abc123')
  assert.equal(album.artist, 'Someone')
  assert.equal(album.tracks.length, 2)
  for (const track of album.tracks) assert.ok(track.url.startsWith(`${BASE}/abc123/`), track.url)
})

test('load sends .torrent bytes as a plain number array', async () => {
  const { calls, torrents } = fakeEngine()

  await torrents.load(new Uint8Array([1, 2, 3]))

  assert.deepEqual(calls[0].args, { source: { torrent: [1, 2, 3] } })
})

test('songInfo answers from the loaded album with its magnet', async () => {
  const { torrents } = fakeEngine()
  const album = await torrents.load(MAGNET)
  const track = album.tracks[1]

  assert.deepEqual(torrents.songInfo('abc123', track.key), {
    infoHash: 'abc123',
    key: track.key,
    title: track.title,
    artist: track.artist,
    album: album.title,
    duration: track.duration,
    magnet: MAGNET
  })
  assert.equal(torrents.songInfo('abc123', 'no-such-key'), undefined)
  assert.equal(torrents.songInfo('other', track.key), undefined)
})

test('annotate updates titles', async () => {
  const { torrents } = fakeEngine()
  const album = await torrents.load(MAGNET)
  const [first, second] = album.tracks

  const annotated = torrents.annotate('abc123', new Map([[first.key, { title: 'Real Title', duration: 180 }]]))

  assert.equal(annotated?.tracks[0].title, 'Real Title')
  assert.equal(annotated?.tracks[0].duration, 180)
  assert.equal(annotated?.tracks[1].title, second.title)
  assert.equal(torrents.songInfo('abc123', first.key)?.title, 'Real Title')
  assert.equal((await torrents.load(MAGNET)).tracks[0].title, 'Real Title')
  assert.equal(torrents.annotate('other', new Map()), undefined)
})
