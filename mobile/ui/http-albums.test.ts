import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HttpPlayable } from '../../src/core/providers/types.ts'
import { PhoneHttpSource } from './http-albums.ts'
import type { Invoke } from './torrents.ts'

const ID = 'd'.repeat(40)
const BASE = 'http://127.0.0.1:4321/http/token'
const ORIGIN = { provider: 'plugin-audius', id: 'abc' }

const playable = (over: Partial<HttpPlayable> = {}): HttpPlayable => ({
  kind: 'http',
  id: ID,
  origin: ORIGIN,
  title: 'Album',
  coverUrl: 'https://cdn.example/cover',
  tracks: [
    {
      title: 'One',
      url: 'https://cdn.example/one.mp3',
      headers: { referer: 'https://site.example/', 'user-agent': 'UA' }
    },
    { title: 'Two', url: 'https://cdn.example/two.m4a', mime: 'audio/aac' },
    { title: 'Three', url: 'https://cdn.example/three' }
  ],
  ...over
})

function fakeEngine(error?: unknown) {
  const calls: { cmd: string; args?: Record<string, unknown> }[] = []
  const invoke: Invoke = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args })
    if (error !== undefined) throw error
    return undefined as T
  }
  return { calls, source: new PhoneHttpSource(invoke, BASE) }
}

test('load registers the files with the engine and returns the album', async () => {
  const { calls, source } = fakeEngine()

  const album = await source.load(playable())

  assert.equal(album.tracks[1].url, `${BASE}/${ID}/1`)
  assert.equal(album.coverUrl, `${BASE}/${ID}/3`)
  assert.deepEqual(calls, [
    {
      cmd: 'http_album',
      args: {
        id: ID,
        files: [
          {
            url: 'https://cdn.example/one.mp3',
            headers: [
              ['referer', 'https://site.example/'],
              ['user-agent', 'UA']
            ],
            mime: 'audio/mpeg'
          },
          { url: 'https://cdn.example/two.m4a', headers: [], mime: 'audio/aac' },
          { url: 'https://cdn.example/three', headers: [], mime: 'audio/mpeg' },
          { url: 'https://cdn.example/cover', headers: [], mime: 'image/jpeg' }
        ]
      }
    }
  ])
})

test('a mime the engine would refuse is cleaned up or replaced, never sent as is', async () => {
  const { calls, source } = fakeEngine()
  const track = (mime: string, url = 'https://cdn.example/x.ogg') => ({ title: mime, url, mime })

  await source.load(
    playable({
      coverUrl: 'https://cdn.example/cover.png',
      tracks: [
        track('Audio/MPEG'),
        track('audio/mpeg; codecs="mp3"'),
        track(' audio/webm ;x=1'),
        track('text/html'),
        track('audio/mp 4'),
        track('image/svg+xml'),
        track('')
      ]
    })
  )

  const files = (calls[0].args as { files: { mime: string }[] }).files
  assert.deepEqual(
    files.map(f => f.mime),
    ['audio/mpeg', 'audio/mpeg', 'audio/webm', 'audio/ogg', 'audio/ogg', 'audio/ogg', 'audio/ogg', 'image/png']
  )
})

test('a refused registration becomes a SourceError', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const { source } = fakeEngine('too many files')

  await assert.rejects(source.load(playable()), {
    name: 'SourceError',
    message: 'The phone couldn’t get this source ready to play.'
  })
  assert.ok(warn.mock.calls.some(c => (c.arguments as unknown[]).includes('too many files')))
  assert.equal(source.songInfo(ID, '1-one'), undefined, 'a refused album is not kept')
})

test('an album without tracks never reaches the engine', async () => {
  const { calls, source } = fakeEngine()

  await assert.rejects(source.load(playable({ tracks: [] })), { name: 'SourceError' })
  assert.deepEqual(calls, [])
})

test('songInfo finds a loaded track', async () => {
  const { source } = fakeEngine()
  await source.load(playable())

  assert.deepEqual(source.songInfo(ID, '2-two'), {
    infoHash: ID,
    key: '2-two',
    title: 'Two',
    artist: undefined,
    album: 'Album',
    duration: undefined,
    http: ORIGIN
  })
  assert.equal(source.songInfo(ID, 'nope'), undefined)
  assert.equal(source.songInfo('e'.repeat(40), '2-two'), undefined)
})

test('only the last 50 albums are kept', async () => {
  const { source } = fakeEngine()
  const id = (n: number) => n.toString(16).padStart(40, '0')
  for (let n = 0; n < 51; n++) await source.load(playable({ id: id(n) }))

  assert.equal(source.songInfo(id(0), '1-one'), undefined)
  assert.ok(source.songInfo(id(1), '1-one'))
  assert.ok(source.songInfo(id(50), '1-one'))
})

test('sends the HLS mime to Rust', async () => {
  const { calls, source } = fakeEngine()

  await source.load(
    playable({
      tracks: [{ title: 'Stream', url: 'https://cdn.example/playlist.m3u8', mime: 'application/vnd.apple.mpegurl' }]
    })
  )

  const files = (calls[0].args as { files: { mime: string }[] }).files
  assert.equal(files[0].mime, 'application/vnd.apple.mpegurl')
})
