import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extensionOf, httpAlbum, httpSongInfo, MIME_BY_EXTENSION } from './http-album.ts'
import type { HttpPlayable } from './providers/types.ts'

const ID = 'c'.repeat(40)
const BASE = 'http://127.0.0.1:4321/http/token'

const playable = (over: Partial<HttpPlayable> = {}): HttpPlayable => ({
  kind: 'http',
  id: ID,
  origin: { provider: 'plugin-audius', id: 'abc' },
  title: 'Some Album',
  artist: 'Some Artist',
  coverUrl: 'https://cdn.example/cover.png',
  tracks: [
    { title: 'First Song!', url: 'https://cdn.example/a.mp3', mime: 'audio/mpeg', duration: 100 },
    { title: 'Second', artist: 'Guest', url: 'https://cdn.example/b.m4a' }
  ],
  ...over
})

test('builds tracks, keys, formats and the cover file like the desktop did', () => {
  const { album, files } = httpAlbum(playable(), BASE)

  assert.equal(album.infoHash, ID)
  assert.equal(album.source, 'http')
  assert.equal(album.tracks.length, 2)
  assert.equal(album.tracks[0].url, `${BASE}/${ID}/0`)
  assert.equal(album.tracks[1].url, `${BASE}/${ID}/1`)
  assert.equal(album.tracks[0].key, '1-first-song')
  assert.equal(album.tracks[1].key, '2-second')
  assert.equal(album.tracks[0].format, 'MP3')
  assert.equal(album.tracks[1].format, 'M4A')
  assert.equal(album.tracks[0].artist, 'Some Artist')
  assert.equal(album.tracks[1].artist, 'Guest')
  assert.equal(album.tracks[0].trackNo, 1)
  assert.equal(album.coverUrl, `${BASE}/${ID}/2`)
  assert.equal(files.length, 3)
  assert.equal(files[2].url, 'https://cdn.example/cover.png')
})

test('a single track has no track number, no cover adds no file, hints win', () => {
  const { album, files } = httpAlbum(
    playable({
      coverUrl: undefined,
      tracks: [{ title: '', url: 'https://cdn.example/stream' }],
      hints: { title: 'Hinted', artist: 'Hint Artist' }
    }),
    BASE
  )

  assert.equal(album.tracks[0].trackNo, undefined)
  assert.equal(album.tracks[0].key, '1-track')
  assert.equal(album.tracks[0].format, 'STREAM')
  assert.equal(album.coverUrl, undefined)
  assert.equal(files.length, 1)
  assert.equal(album.title, 'Hinted')
  assert.equal(album.artist, 'Hint Artist')
})

test('an album without tracks is refused', () => {
  assert.throws(() => httpAlbum(playable({ tracks: [] }), BASE), {
    name: 'SourceError',
    message: 'That source has no playable tracks.'
  })
})

test('song info carries the plugin origin', () => {
  const { album } = httpAlbum(playable(), BASE)

  assert.deepEqual(httpSongInfo(album, { provider: 'plugin-audius', id: 'abc' }, '2-second'), {
    infoHash: ID,
    key: '2-second',
    title: 'Second',
    artist: 'Guest',
    album: 'Some Album',
    duration: undefined,
    http: { provider: 'plugin-audius', id: 'abc' }
  })
  assert.equal(httpSongInfo(album, { provider: 'p', id: 'i' }, 'nope'), undefined)
})

test('extensions and mime types', () => {
  assert.equal(extensionOf('https://x.example/a/b.MP3?x=1'), 'mp3')
  assert.equal(extensionOf('https://x.example/stream'), '')
  assert.equal(extensionOf('not a url'), '')
  assert.equal(MIME_BY_EXTENSION.m4a, 'audio/mp4')
})

test('marks HLS tracks', () => {
  const { album } = httpAlbum(
    playable({
      tracks: [
        { title: 'Playlist', url: 'https://cdn.example/a.m3u8', mime: 'application/vnd.apple.mpegurl' },
        { title: 'Plain', url: 'https://cdn.example/b.mp3', mime: 'audio/mpeg' }
      ]
    }),
    BASE
  )
  assert.equal(album.tracks[0].hls, true)
  assert.equal('hls' in album.tracks[1], false)
})
