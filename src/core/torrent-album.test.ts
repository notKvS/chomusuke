import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SourceError } from './source.ts'
import { albumFromTorrent, type TorrentMeta } from './torrent-album.ts'

const meta = (files: TorrentMeta['files']): TorrentMeta => ({
  infoHash: 'abc123',
  name: 'Album',
  pieceLength: 16_384,
  files
})

test('builds tracks, urls and the cover', () => {
  const { album, servable } = albumFromTorrent(
    meta([
      { path: 'Album/01 - A.mp3', length: 100 },
      { path: 'Album/02 - B.flac', length: 200 },
      { path: 'Album/cover.jpg', length: 50 }
    ]),
    {},
    'http://h/media/t'
  )

  assert.deepEqual(
    album.tracks.map(t => t.url),
    ['http://h/media/t/abc123/0', 'http://h/media/t/abc123/1']
  )
  assert.equal(album.coverUrl, 'http://h/media/t/abc123/2')
  assert.equal(album.totalSize, 300)
  assert.deepEqual(
    [...servable],
    [
      [0, 'audio/mpeg'],
      [1, 'audio/flac'],
      [2, 'image/jpeg']
    ]
  )
})

test('hints override title and artist', () => {
  const { album } = albumFromTorrent(
    meta([{ path: 'Album/01 - A.mp3', length: 100 }]),
    { title: 'Hinted', artist: 'Someone' },
    'http://h/media/t'
  )

  assert.equal(album.title, 'Hinted')
  assert.equal(album.artist, 'Someone')
  assert.equal(album.tracks[0].artist, 'Someone')
})

test('no audio throws', () => {
  assert.throws(
    () => albumFromTorrent(meta([{ path: 'Album/readme.txt', length: 1 }]), {}, 'http://h/media/t'),
    new SourceError("This torrent doesn't contain any playable audio.")
  )
})

test('too many files throws', () => {
  const files = Array.from({ length: 50_001 }, (_, i) => ({ path: `Album/${i}.mp3`, length: 1 }))
  assert.throws(
    () => albumFromTorrent(meta(files), {}, 'http://h/media/t'),
    new SourceError('This torrent is too large to open.')
  )
})

test('a parent-directory path throws', () => {
  for (const unsafe of ['../x.mp3', 'Album/../../x.mp3', '/x.mp3', 'C:/x.mp3', 'C:\\x.mp3']) {
    assert.throws(
      () => albumFromTorrent(meta([{ path: unsafe, length: 1 }]), {}, 'http://h/media/t'),
      new SourceError('This torrent contains unsafe file paths and was blocked.'),
      unsafe
    )
  }
})
