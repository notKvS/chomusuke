import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { HLS_MIME } from '../core/hls.ts'
import type { HttpPlayable } from '../core/providers/types.ts'
import { SourceError } from '../core/source.ts'
import { HttpSource } from './http-source.ts'
import { type StreamableFile, startStreamServer } from './stream-server.ts'

const ID = 'b'.repeat(40)
const DATA = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251))

let upstream: http.Server
let base = ''
const seen: Array<{ url: string; range?: string; referer?: string; cookie?: string }> = []

const PLAYLIST = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-TARGETDURATION:10',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXT-X-MAP:URI="init.mp4"',
  '#EXTINF:10.0,',
  'seg1.m4s',
  '#EXTINF:10.0,',
  'seg2.m4s',
  '#EXT-X-ENDLIST',
  ''
].join('\n')
const NAMED_PLAYLIST = PLAYLIST.replace('init.mp4', 'init.bin').replace('seg1.m4s', 'a.aac')
let stalePlaylists = 0

before(async () => {
  upstream = http.createServer((req, res) => {
    seen.push({
      url: req.url ?? '',
      range: req.headers.range,
      referer: req.headers.referer,
      cookie: req.headers.cookie
    })
    if (req.url === '/hls/pl') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end(PLAYLIST)
      return
    }
    if (req.url === '/hls/pl-typed') {
      res.writeHead(200, { 'Content-Type': 'audio/mpegurl; charset=utf-8' }).end(PLAYLIST)
      return
    }
    if (req.url === '/hls/pl-untyped') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(PLAYLIST)
      return
    }
    if (req.url === '/hls/pl-named') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end(NAMED_PLAYLIST)
      return
    }
    if (req.url === '/hls/pl-huge') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      for (let i = 0; i < 20 && !res.destroyed; i++) res.write(Buffer.alloc(65_536, '#'))
      res.end()
      return
    }
    if (req.url === '/hls/pl-stale') {
      // The first listing points at pieces whose signature has expired; later ones are fresh.
      const piece = stalePlaylists++ === 0 ? '/stale/seg.m4s' : '/hls/seg.m4s'
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' })
      res.end(`#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:10.0,\n${piece}\n#EXT-X-ENDLIST\n`)
      return
    }
    if (req.url === '/stale/seg.m4s') {
      if (req.headers.range === 'bytes=0-0') {
        res
          .writeHead(206, { 'Content-Range': `bytes 0-0/${DATA.length}`, 'Content-Length': 1 })
          .end(DATA.subarray(0, 1))
      } else {
        res.writeHead(403).end()
      }
      return
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/song.mp3' }).end()
      return
    }
    if (req.url === '/gone.mp3') {
      res.writeHead(403).end()
      return
    }
    if (req.url === '/cover.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': 4 }).end(Buffer.from([1, 2, 3, 4]))
      return
    }
    if (req.url === '/page.html') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': 4 }).end('<b/>')
      return
    }
    const rangeable = req.url === '/song.mp3' || req.url?.startsWith('/hls/')
    const match = rangeable ? /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '') : null
    if (match) {
      const [start, end] = [Number(match[1]), Math.min(Number(match[2]), DATA.length - 1)]
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${DATA.length}`,
        'Content-Length': end - start + 1
      })
      res.end(DATA.subarray(start, end + 1))
      return
    }
    // No Range support: the whole file, whatever was asked.
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': DATA.length })
    res.end(DATA)
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
})

after(() => {
  upstream.closeAllConnections()
  upstream.close()
})

const playable = (urls: string[], headers?: Record<string, string>): HttpPlayable => ({
  kind: 'http',
  id: ID,
  origin: { provider: 'plugin-demo', id: 'song-1' },
  title: 'An album',
  artist: 'An artist',
  tracks: urls.map((url, i) => ({ title: `Song ${i + 1}`, url, headers }))
})

const bytes = async (stream: AsyncIterable<Uint8Array>): Promise<Buffer> => {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

const source = () => new HttpSource('http://127.0.0.1:1/media/token', { allowPrivate: true })

test('load builds an album whose tracks point at the stream server', () => {
  const album = source().load(playable([`${base}/song.mp3`, `${base}/other.flac`]))
  assert.equal(album.infoHash, ID)
  assert.equal(album.source, 'http')
  assert.equal(album.artist, 'An artist')
  assert.deepEqual(
    album.tracks.map(t => [t.id, t.url, t.title, t.trackNo, t.format]),
    [
      [`${ID}:0`, `http://127.0.0.1:1/media/token/${ID}/0`, 'Song 1', 1, 'MP3'],
      [`${ID}:1`, `http://127.0.0.1:1/media/token/${ID}/1`, 'Song 2', 2, 'FLAC']
    ]
  )
  assert.throws(() => source().load({ ...playable([]) }), SourceError)
})

test('the cover is served through the stream server as one more file', async () => {
  const http = source()
  const album = http.load({ ...playable([`${base}/song.mp3`]), coverUrl: `${base}/cover.png` })
  assert.equal(album.coverUrl, `http://127.0.0.1:1/media/token/${ID}/1`)
  assert.equal(album.tracks.length, 1)
  const cover = await http.resolveFile(ID, 1)
  assert.equal(cover?.mime, 'image/png')
  assert.deepEqual(await bytes(cover?.createReadStream(0, 3) ?? []), Buffer.from([1, 2, 3, 4]))
})

test('a server can’t make us pass on html as audio', async () => {
  const http = source()
  http.load(playable([`${base}/page.html`]))
  assert.equal((await http.resolveFile(ID, 0))?.mime, 'audio/mpeg')
})

test('serves byte ranges from an upstream that supports Range', async () => {
  const http = source()
  http.load(playable([`${base}/song.mp3`]))
  const file = await http.resolveFile(ID, 0)
  assert.ok(file)
  assert.equal(file.length, DATA.length)
  // application/octet-stream says nothing: the extension decides.
  assert.equal(file.mime, 'audio/mpeg')
  assert.deepEqual(await bytes(file.createReadStream(10, 19)), DATA.subarray(10, 20))
  assert.deepEqual(await bytes(file.createReadStream(990, 999)), DATA.subarray(990, 1000))
  assert.equal(seen.at(-1)?.range, 'bytes=990-999')
})

test('skips ahead itself when the upstream ignores Range', async () => {
  const http = source()
  http.load(playable([`${base}/plain.mp3`]))
  const file = await http.resolveFile(ID, 0)
  assert.ok(file)
  assert.equal(file.length, DATA.length)
  assert.equal(file.mime, 'audio/mpeg')
  assert.deepEqual(await bytes(file.createReadStream(300, 309)), DATA.subarray(300, 310))
})

test('follows redirects and sends only declared headers, without cookies leaving the host', async () => {
  const http = source()
  http.load(playable([`${base}/redirect`], { Referer: 'https://example.org/', Cookie: 'a=b' }))
  const file = await http.resolveFile(ID, 0)
  assert.equal(file?.length, DATA.length)
  const last = seen.at(-1)
  assert.equal(last?.url, '/song.mp3')
  assert.equal(last?.referer, 'https://example.org/')
  assert.equal(last?.cookie, 'a=b') // same origin: kept
})

test('an upstream error fails the lookup with a message for the user', async () => {
  const http = source()
  http.load(playable([`${base}/gone.mp3`]))
  await assert.rejects(http.resolveFile(ID, 0), (err: Error) => err instanceof SourceError && /403/.test(err.message))
})

test('unknown albums and tracks resolve to nothing', async () => {
  const http = source()
  http.load(playable([`${base}/song.mp3`]))
  assert.equal(await http.resolveFile(ID, 5), undefined)
  assert.equal(await http.resolveFile('c'.repeat(40), 0), undefined)
})

test('refuses plain http and private addresses unless told otherwise', async () => {
  const strict = new HttpSource('http://127.0.0.1:1/media/token')
  strict.load(playable([`${base}/song.mp3`]))
  await assert.rejects(strict.resolveFile(ID, 0), SourceError)
  strict.load({ ...playable(['https://localhost/song.mp3']) })
  await assert.rejects(strict.resolveFile(ID, 0), (err: Error) => /private/.test(err.message))
})

test('plays through the stream server like any other file', async () => {
  let httpSource: HttpSource | undefined
  const server = await startStreamServer((hash, index) => httpSource?.resolveFile(hash, index))
  try {
    httpSource = new HttpSource(server.baseUrl, { allowPrivate: true })
    const album = httpSource.load(playable([`${base}/song.mp3`]))
    const res = await fetch(album.tracks[0].url, { headers: { Range: 'bytes=100-199' } })
    assert.equal(res.status, 206)
    assert.equal(res.headers.get('content-range'), `bytes 100-199/${DATA.length}`)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), DATA.subarray(100, 200))

    // A track the upstream refuses is a 502, not a hung request.
    const broken = httpSource.load({ ...playable([`${base}/gone.mp3`]), id: 'd'.repeat(40) })
    assert.equal((await fetch(broken.tracks[0].url)).status, 502)
  } finally {
    await server.close()
  }
})

test('songInfo says what is needed to rate a track and find it again', () => {
  const http = source()
  const album = http.load({ ...playable([`${base}/song.mp3`]), origin: { provider: 'plugin-demo', id: 'abc123' } })
  assert.deepEqual(http.songInfo(ID, album.tracks[0].key), {
    infoHash: ID,
    key: album.tracks[0].key,
    title: 'Song 1',
    artist: 'An artist',
    album: 'An album',
    duration: undefined,
    http: { provider: 'plugin-demo', id: 'abc123' }
  })
  assert.equal(http.songInfo(ID, 'nope'), undefined)
  assert.equal(http.songInfo('c'.repeat(40), album.tracks[0].key), undefined)
})

const hlsPlayable = (url: string, mime?: string): HttpPlayable => ({
  ...playable([url]),
  tracks: [{ title: 'Song 1', url, ...(mime ? { mime } : {}) }]
})

const text = async (file: StreamableFile | undefined): Promise<string> => {
  assert.ok(file)
  return (await bytes(file.createReadStream(0, file.length - 1))).toString()
}

test('serves a rewritten HLS playlist', async () => {
  const http = source()
  http.load(hlsPlayable(`${base}/hls/pl`, HLS_MIME))
  const file = await http.resolveFile(ID, 0)
  assert.ok(file)
  assert.equal(file.mime, HLS_MIME)
  const served = await text(file)
  assert.equal(file?.length, Buffer.byteLength(served))
  assert.deepEqual(
    served.match(/http:\/\/127\.0\.0\.1:1\/media\/token\/[^"\s]+/g),
    [0, 1, 2].map(n => `http://127.0.0.1:1/media/token/${ID}/0/${n}`)
  )
  assert.ok(served.includes('#EXT-X-MAP:URI="http://127.0.0.1:1/media/token/'))
  assert.ok(!served.includes('seg1.m4s'))
  // Ranged reads slice the rewritten text.
  assert.equal((await bytes(file.createReadStream(0, 6))).toString(), '#EXTM3U')
})

test('detects HLS from the upstream type, or from the body', async () => {
  for (const path of ['pl-typed', 'pl-untyped']) {
    const http = source()
    http.load(hlsPlayable(`${base}/hls/${path}`))
    const file = await http.resolveFile(ID, 0)
    assert.equal(file?.mime, HLS_MIME, path)
    assert.ok((await text(file)).includes(`/media/token/${ID}/0/1`), path)
  }
})

test('serves a piece with Range', async () => {
  const http = source()
  http.load(hlsPlayable(`${base}/hls/pl`, HLS_MIME))
  const piece = await http.resolveFile(ID, 0, 1)
  assert.ok(piece)
  assert.equal(piece.mime, 'audio/mp4')
  assert.equal(piece.length, DATA.length)
  assert.deepEqual(await bytes(piece.createReadStream(2, 5)), DATA.subarray(2, 6))
  assert.equal(seen.at(-1)?.url, '/hls/seg1.m4s')
  assert.equal(seen.at(-1)?.range, 'bytes=2-5')
  assert.equal(await http.resolveFile(ID, 0, 3), undefined)
})

test('the init map is always audio/mp4, segments get their type from the extension', async () => {
  const http = source()
  http.load(hlsPlayable(`${base}/hls/pl-named`, HLS_MIME))
  assert.equal((await http.resolveFile(ID, 0, 0))?.mime, 'audio/mp4')
  assert.equal((await http.resolveFile(ID, 0, 1))?.mime, 'audio/aac')
})

test('a piece of a track that is not HLS resolves to nothing', async () => {
  const http = source()
  http.load(playable([`${base}/song.mp3`]))
  assert.equal(await http.resolveFile(ID, 0, 0), undefined)
})

test('re-fetches the playlist once when a piece is stale', async () => {
  const http = source()
  http.load(hlsPlayable(`${base}/hls/pl-stale`, HLS_MIME))
  const piece = await http.resolveFile(ID, 0, 0)
  assert.ok(piece)
  assert.deepEqual(await bytes(piece.createReadStream(2, 5)), DATA.subarray(2, 6))
  assert.equal(seen.filter(s => s.url === '/hls/pl-stale').length, 2)
  assert.equal(seen.at(-1)?.url, '/hls/seg.m4s')
})

test('refuses a playlist over 1 MB while reading it', async () => {
  const http = source()
  http.load(hlsPlayable(`${base}/hls/pl-huge`, HLS_MIME))
  await assert.rejects(
    http.resolveFile(ID, 0),
    (err: Error) => err instanceof SourceError && /too big/.test(err.message)
  )
})

test('checks every piece like any other upstream link', async () => {
  const strict = new HttpSource('http://127.0.0.1:1/media/token')
  strict.load(hlsPlayable('https://cdn.example/pl.m3u8', HLS_MIME))
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = (() => {
    calls++
    throw new Error('the network must not be reached')
  }) as typeof fetch
  try {
    for (const piece of ['https://10.0.0.1/seg.m4s', 'http://cdn.example/seg.m4s', 'https://u:p@cdn.example/seg.m4s']) {
      strict.seedPlaylist(
        ID,
        0,
        `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\n${piece}\n`,
        'https://cdn.example/pl.m3u8'
      )
      await assert.rejects(strict.resolveFile(ID, 0, 0), SourceError, piece)
    }
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = original
  }
})

test('sign-in headers go to pieces on the playlist’s host but not to pieces on another host', async () => {
  const cookies: Array<string | undefined> = []
  const other = http.createServer((req, res) => {
    cookies.push(req.headers.cookie)
    res.writeHead(206, { 'Content-Range': `bytes 0-0/${DATA.length}`, 'Content-Length': 1 }).end(DATA.subarray(0, 1))
  })
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
  try {
    const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
    const hls = source()
    hls.load({
      ...hlsPlayable(`${base}/hls/pl`, HLS_MIME),
      tracks: [{ title: 'Song', url: `${base}/hls/pl-cross`, mime: HLS_MIME, headers: { Cookie: 'a=b', Referer: 'r' } }]
    })
    hls.seedPlaylist(
      ID,
      0,
      `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\n${base}/hls/seg1.m4s\n#EXTINF:1,\n${elsewhere}/seg2.m4s\n`,
      `${base}/hls/pl-cross`
    )
    await hls.resolveFile(ID, 0, 0)
    await hls.resolveFile(ID, 0, 1)
    assert.equal(seen.findLast(s => s.url === '/hls/seg1.m4s')?.cookie, 'a=b')
    assert.deepEqual(cookies, [undefined])
  } finally {
    other.closeAllConnections()
    other.close()
  }
})

test('pieces on the track’s origin get no sign-in headers when the playlist came from elsewhere', async () => {
  const hls = source()
  hls.load({
    ...hlsPlayable(`${base}/hls/pl`, HLS_MIME),
    tracks: [{ title: 'Song', url: `${base}/start`, mime: HLS_MIME, headers: { Cookie: 'a=b' } }]
  })
  // The playlist's final address (after a redirect) is on another origin than the track's.
  hls.seedPlaylist(
    ID,
    0,
    `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\n${base}/hls/seg1.m4s\n`,
    'http://127.0.0.1:1/p.m3u8'
  )
  await hls.resolveFile(ID, 0, 0)
  const asked = seen.findLast(s => s.url === '/hls/seg1.m4s')
  assert.ok(asked)
  assert.equal(asked.cookie, undefined)
})

test('pieces get no sign-in headers when the track’s URL redirected to a playlist on another host', async () => {
  const cookies: Array<string | undefined> = []
  const other = http.createServer((req, res) => {
    if (req.url === '/pl.m3u8') {
      res
        .writeHead(200, { 'Content-Type': HLS_MIME })
        .end('#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\nseg.m4s\n#EXT-X-ENDLIST\n')
      return
    }
    cookies.push(req.headers.cookie)
    res.writeHead(206, { 'Content-Range': `bytes 0-0/${DATA.length}`, 'Content-Length': 1 }).end(DATA.subarray(0, 1))
  })
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
  const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
  const home = http.createServer((_req, res) => res.writeHead(302, { Location: `${elsewhere}/pl.m3u8` }).end())
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve))
  try {
    const hls = source()
    hls.load({
      ...hlsPlayable(`${base}/hls/pl`, HLS_MIME),
      tracks: [
        {
          title: 'Song',
          url: `http://127.0.0.1:${(home.address() as AddressInfo).port}/start`,
          mime: HLS_MIME,
          headers: { Cookie: 'a=b', Authorization: 'Bearer t' }
        }
      ]
    })
    assert.ok((await text(await hls.resolveFile(ID, 0))).includes(`/media/token/${ID}/0/0`))
    await hls.resolveFile(ID, 0, 0)
    assert.deepEqual(cookies, [undefined])
  } finally {
    for (const server of [home, other]) {
      server.closeAllConnections()
      server.close()
    }
  }
})

const lazyPlayable = (refs: string[]): HttpPlayable => ({
  ...playable([]),
  tracks: refs.map((ref, i) => ({ title: `Song ${i + 1}`, ref, format: 'FLAC' }))
})

test('a track that came with a ref has its file found when it is played, and the next one right after', async () => {
  const asked: string[] = []
  const files: Record<string, string> = { one: `${base}/song.mp3`, two: `${base}/plain.mp3`, three: `${base}/song.mp3` }
  const http = new HttpSource('http://127.0.0.1:1/media/token', {
    allowPrivate: true,
    resolveTrack: async (provider, ref) => {
      assert.equal(provider, 'plugin-demo')
      asked.push(ref)
      return { url: files[ref] }
    }
  })
  const album = http.load(lazyPlayable(['one', 'two', 'three']))
  assert.equal(album.tracks[0].format, 'FLAC')
  assert.deepEqual(asked, [], 'nothing is looked up when the album opens')

  const [file, again] = await Promise.all([http.resolveFile(ID, 0), http.resolveFile(ID, 0)])
  assert.equal(file?.length, DATA.length)
  assert.equal(again?.length, DATA.length)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(asked, ['one', 'two'], 'once each, the next one ahead of time')
  assert.ok(file)
  assert.deepEqual(await bytes(file.createReadStream(10, 19)), DATA.subarray(10, 20))
})

test('a found file that has gone stale is looked up again', async () => {
  const answers = [`${base}/stale/seg.m4s`, `${base}/song.mp3`]
  const http = new HttpSource('http://127.0.0.1:1/media/token', {
    allowPrivate: true,
    resolveTrack: async () => ({ url: answers.shift() ?? '' })
  })
  http.load(lazyPlayable(['one']))
  const file = await http.resolveFile(ID, 0)
  assert.ok(file)
  assert.deepEqual(await bytes(file.createReadStream(10, 19)), DATA.subarray(10, 20))
  assert.equal(answers.length, 0)
})

test('a track whose file can’t be found fails with the plugin’s message, and is tried again next time', async () => {
  let fail = true
  const http = new HttpSource('http://127.0.0.1:1/media/token', {
    allowPrivate: true,
    resolveTrack: async () => {
      if (fail) throw new SourceError('KHInsider has no file for that track.')
      return { url: `${base}/song.mp3` }
    }
  })
  http.load(lazyPlayable(['one']))
  await assert.rejects(http.resolveFile(ID, 0), /no file for that track/)
  fail = false
  assert.equal((await http.resolveFile(ID, 0))?.length, DATA.length)

  const nobody = source()
  nobody.load(lazyPlayable(['one']))
  await assert.rejects(nobody.resolveFile(ID, 0), SourceError)
})
