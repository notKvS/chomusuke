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

function fakeEngine({ meta = META as object, addError }: { meta?: object; addError?: unknown } = {}) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = []
  const invoke: Invoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args })
    if (cmd === 'torrent_add' && addError !== undefined) throw addError
    return (cmd === 'torrent_add' ? meta : null) as T
  }
  return { calls, torrents: new PhoneTorrents(invoke, BASE) }
}

const NO_PEERS = 'No peers answered for this torrent. It may be dead — try another one.'
const UNSAFE_PATHS = 'This torrent contains unsafe file paths and was blocked.'
const INVALID = "That isn't a valid torrent."

for (const { name, error, message, logged } of [
  { name: 'no peers', error: { kind: 'noPeers' }, message: NO_PEERS, logged: false },
  {
    name: 'unsafe paths',
    error: { kind: 'unsafePaths', detail: 'path traversal detected, ".." in filename' },
    message: UNSAFE_PATHS,
    logged: true
  },
  {
    name: 'any other engine error',
    error: { kind: 'invalid', detail: 'error decoding torrent' },
    message: INVALID,
    logged: true
  },
  { name: 'an unexpected error shape', error: new Error('IPC broke'), message: INVALID, logged: true },
  { name: 'an unknown kind', error: { kind: 'later', detail: 'new' }, message: INVALID, logged: true }
]) {
  test(`a failed add shows the desktop message for ${name}`, async t => {
    const warn = t.mock.method(console, 'warn', () => {})
    const { torrents } = fakeEngine({ addError: error })

    await assert.rejects(torrents.load(MAGNET), { name: 'SourceError', message })

    assert.equal(warn.mock.callCount() > 0, logged)
    if (logged)
      assert.ok(
        warn.mock.calls.some(c => (c.arguments as unknown[]).includes(error)),
        'the raw error is logged'
      )
  })
}

test('a torrent the album builder rejects is removed from the engine', async t => {
  t.mock.method(console, 'warn', () => {})
  const noAudio = { ...META, files: [{ path: 'Album/notes.txt', length: 10 }] }
  const { calls, torrents } = fakeEngine({ meta: noAudio })

  await assert.rejects(torrents.load(MAGNET), { message: "This torrent doesn't contain any playable audio." })

  assert.deepEqual(calls.at(-1), { cmd: 'torrent_remove', args: { infoHash: 'abc123' } })
})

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
