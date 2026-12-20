import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { HLS_MIME, isHlsType, parseHlsPlaylist, pieceMime, rewriteHlsPlaylist } from './hls.ts'
import { SourceError } from './source.ts'

const URL0 = 'https://cdn.example/a/playlist.m3u8'
const SOUNDCLOUD = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-TARGETDURATION:10',
  '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXT-X-PLAYLIST-TYPE:VOD',
  '#EXT-X-MAP:URI="https://cdn.example/a/init.mp4?x=1"',
  '#EXTINF:10.0,',
  'https://cdn.example/a/data000.m4s?x=1',
  '#EXTINF:10.0,',
  'https://cdn.example/a/data001.m4s?x=1',
  '#EXT-X-ENDLIST'
].join('\n')

const withLine = (line: string): string => SOUNDCLOUD.replace('#EXT-X-ENDLIST', `${line}\n#EXT-X-ENDLIST`)

test('exposes the HLS mime type', () => {
  assert.equal(HLS_MIME, 'application/vnd.apple.mpegurl')
})

test('parses a VOD playlist with an init map', () => {
  const { pieces, lines } = parseHlsPlaylist(SOUNDCLOUD, URL0)
  assert.deepEqual(pieces, [
    'https://cdn.example/a/init.mp4?x=1',
    'https://cdn.example/a/data000.m4s?x=1',
    'https://cdn.example/a/data001.m4s?x=1'
  ])
  assert.deepEqual(lines, SOUNDCLOUD.split('\n'))
})

test('accepts ENDLIST without a playlist type, and PLAYLIST-TYPE:VOD without ENDLIST', () => {
  assert.equal(parseHlsPlaylist('#EXTM3U\n#EXTINF:1,\ns.ts\n#EXT-X-ENDLIST', URL0).pieces.length, 1)
  assert.equal(parseHlsPlaylist('#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:1,\ns.ts', URL0).pieces.length, 1)
})

test('copes with CRLF line endings', () => {
  const playlist = parseHlsPlaylist(SOUNDCLOUD.replaceAll('\n', '\r\n'), URL0)
  assert.equal(playlist.pieces[1], 'https://cdn.example/a/data000.m4s?x=1')
  const lf = rewriteHlsPlaylist(parseHlsPlaylist(SOUNDCLOUD, URL0), n => `/x/${n}`)
  assert.equal(
    rewriteHlsPlaylist(playlist, n => `/x/${n}`),
    lf
  )
})

test('resolves relative URIs against the final URL', () => {
  const text = '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-MAP:URI="../init.mp4"\n#EXTINF:5,\nseg0.ts\n#EXT-X-ENDLIST'
  const { pieces } = parseHlsPlaylist(text, 'https://cdn.example/a/b/playlist.m3u8')
  assert.deepEqual(pieces, ['https://cdn.example/a/init.mp4', 'https://cdn.example/a/b/seg0.ts'])
})

test('refuses what we cannot serve', () => {
  const refused: Record<string, string> = {
    'no #EXTM3U': SOUNDCLOUD.replace('#EXTM3U\n', ''),
    'live playlist': SOUNDCLOUD.replace('#EXT-X-PLAYLIST-TYPE:VOD\n', '').replace('#EXT-X-ENDLIST', ''),
    'variant playlist': withLine('#EXT-X-STREAM-INF:BANDWIDTH=1000'),
    encrypted: withLine('#EXT-X-KEY:METHOD=AES-128,URI="https://cdn.example/k"'),
    'sample-aes': withLine('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://cdn.example/k"'),
    'byte ranges': withLine('#EXT-X-BYTERANGE:100@0'),
    'ranged map': SOUNDCLOUD.replace('init.mp4?x=1"', 'init.mp4?x=1",BYTERANGE="10@0"'),
    'too big': `${SOUNDCLOUD}\n#${'x'.repeat(1_048_576)}`,
    'too many pieces': `#EXTM3U\n#EXT-X-ENDLIST\n${'s.ts\n'.repeat(5001)}`
  }
  for (const [name, text] of Object.entries(refused))
    assert.throws(() => parseHlsPlaylist(text, URL0), SourceError, name)
})

test('allows exactly 5,000 pieces and EXT-X-KEY METHOD=NONE', () => {
  assert.equal(parseHlsPlaylist(`#EXTM3U\n#EXT-X-ENDLIST\n${'s.ts\n'.repeat(5000)}`, URL0).pieces.length, 5000)
  assert.equal(parseHlsPlaylist(withLine('#EXT-X-KEY:METHOD=NONE'), URL0).pieces.length, 3)
})

test('measures the size limit in bytes, not characters', () => {
  const text = `#EXTM3U\n#EXT-X-ENDLIST\n#${'é'.repeat(524_288)}`
  assert.ok(text.length < 1_048_576)
  assert.throws(() => parseHlsPlaylist(text, URL0), SourceError)
})

test('rewrites piece URIs and keeps the allow-listed tags', () => {
  const playlist = parseHlsPlaylist(SOUNDCLOUD, URL0)
  const out = rewriteHlsPlaylist(playlist, n => `/x/${n}`).split('\n')
  assert.deepEqual(out, [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MEDIA-SEQUENCE:0',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    '#EXT-X-MAP:URI="/x/0"',
    '#EXTINF:10.0,',
    '/x/1',
    '#EXTINF:10.0,',
    '/x/2',
    '#EXT-X-ENDLIST'
  ])
})

test('drops every tag that is not on the media playlist allow-list, with whatever address it carries', () => {
  const dropped = [
    '#EXT-X-PART:DURATION=1,URI="http://192.168.1.1/part"',
    '#EXT-X-PRELOAD-HINT:TYPE=PART,URI="http://192.168.1.1/hint"',
    '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="http://192.168.1.1/iframes"',
    '#EXT-X-DATERANGE:ID="a",START-DATE="2026-01-01T00:00:00Z",X-ASSET-URI="http://192.168.1.1/asset"',
    '# a comment http://192.168.1.1/comment'
  ]
  for (const line of dropped) {
    const playlist = parseHlsPlaylist(withLine(line), URL0)
    assert.equal(playlist.pieces.length, 3, line)
    const out = rewriteHlsPlaylist(playlist, n => `/x/${n}`)
    assert.ok(!out.includes('192.168.1.1'), out)
    assert.deepEqual(
      out.split('\n'),
      rewriteHlsPlaylist(parseHlsPlaylist(SOUNDCLOUD, URL0), n => `/x/${n}`).split('\n')
    )
  }
})

test('the EXT-X-MAP piece is its URI attribute, not one whose name ends in URI', () => {
  const text = SOUNDCLOUD.replace(
    '#EXT-X-MAP:URI="https://cdn.example/a/init.mp4?x=1"',
    '#EXT-X-MAP:X-A-URI="https://cdn/init.mp4",URI="http://127.0.0.1:8080/x"'
  )
  const playlist = parseHlsPlaylist(text, URL0)
  assert.equal(playlist.pieces[0], 'http://127.0.0.1:8080/x')
  const out = rewriteHlsPlaylist(playlist, n => `/x/${n}`)
  assert.ok(out.split('\n').includes('#EXT-X-MAP:URI="/x/0"'), out)
  assert.ok(!out.includes('cdn/init.mp4') && !out.includes('127.0.0.1:8080'), out)
})

test('EXT-X-KEY passes only as METHOD=NONE with no URI, read from its own attributes', () => {
  for (const line of [
    '#EXT-X-KEY:KEYFORMAT="METHOD=NONE,",METHOD=AES-128,URI="https://cdn.example/k"',
    '#EXT-X-KEY:METHOD=NONE,URI="http://192.168.1.1/k"',
    '#EXT-X-KEY:X-METHOD=NONE',
    '#EXT-X-KEY'
  ])
    assert.throws(() => parseHlsPlaylist(withLine(line), URL0), SourceError, line)
  const out = rewriteHlsPlaylist(parseHlsPlaylist(withLine('#EXT-X-KEY:METHOD=NONE'), URL0), n => `/x/${n}`)
  assert.ok(out.split('\n').includes('#EXT-X-KEY:METHOD=NONE'), out)
})

test('a real SoundCloud playlist keeps every piece and its map', () => {
  const text = readFileSync(path.join(import.meta.dirname, 'fixtures', 'soundcloud.m3u8'), 'utf8')
  const url = 'https://playback.media-streaming.soundcloud.cloud/x/aac_96k/y/playlist.m3u8'
  const playlist = parseHlsPlaylist(text, url)
  const segments = text.split('\n').filter(line => line.startsWith('https://'))
  assert.equal(segments.length, 25)
  assert.deepEqual(playlist.pieces.slice(1), segments)
  assert.match(playlist.pieces[0], /\/init\.mp4\?/)
  const out = rewriteHlsPlaylist(playlist, n => `/x/${n}`).split('\n')
  assert.deepEqual(
    out.filter(line => !line.startsWith('#EXTINF:')),
    [
      '#EXTM3U',
      '#EXT-X-VERSION:7',
      '#EXT-X-TARGETDURATION:10',
      '#EXT-X-MEDIA-SEQUENCE:0',
      '#EXT-X-PLAYLIST-TYPE:VOD',
      '#EXT-X-MAP:URI="/x/0"',
      ...segments.map((_, i) => `/x/${i + 1}`),
      '#EXT-X-ENDLIST'
    ]
  )
  assert.equal(out.filter(line => line.startsWith('#EXTINF:')).length, 25)
})

test('pieceMime fixes the type from the extension', () => {
  assert.equal(pieceMime('https://cdn.example/a.aac?q=1'), 'audio/aac')
  assert.equal(pieceMime('https://cdn.example/a.ts'), 'video/mp2t')
  assert.equal(pieceMime('https://cdn.example/a/data000.m4s?x=1'), 'audio/mp4')
  assert.equal(pieceMime('https://cdn.example/a/init.mp4'), 'audio/mp4')
  assert.equal(pieceMime('https://cdn.example/a/noext'), 'audio/mp4')
})

test('isHlsType matches the playlist types, ignoring case and parameters', () => {
  for (const type of [
    'application/vnd.apple.mpegurl',
    'Application/X-MPEGURL',
    'audio/mpegurl; charset=utf-8',
    'AUDIO/x-mpegurl'
  ])
    assert.equal(isHlsType(type), true, type)
  assert.equal(isHlsType('audio/mpeg'), false)
  assert.equal(isHlsType(null), false)
  assert.equal(isHlsType(undefined), false)
})
