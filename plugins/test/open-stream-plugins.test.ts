// Offline tests for the HearThis.at, Wikimedia Commons and KHInsider plugins. HearThis.at's rows are trimmed from its
// public API's answers; Wikimedia's follow the MediaWiki API docs; KHInsider's follow the JSON front end as the
// WioLand BitChord module reads it.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import {
  type PluginManifest,
  parseRepository,
  sanitizeResolvedTrack,
  sanitizeStreamAlbum,
  sanitizeStreamResults
} from '../../src/core/plugin-host/manifest.ts'
import hearthis from '../src/hearthis.ts'
import khinsider, { pickFile, seconds } from '../src/khinsider.ts'
import wikimedia, { nameOf } from '../src/wikimedia-audio.ts'

const manifests = parseRepository(
  JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'index.json'), 'utf8')),
  'https://example.org/index.json'
)
const manifestOf = (id: string): PluginManifest => manifests.find(m => m.id === id) as PluginManifest

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

type Reply = { status?: number; json?: unknown }
const requested: string[] = []
function stubFetch(routes: Array<[RegExp, Reply]>) {
  requested.length = 0
  globalThis.fetch = (async (url: string) => {
    requested.push(url)
    const reply = routes.find(([pattern]) => pattern.test(url))?.[1] ?? { status: 404 }
    const status = reply.status ?? 200
    return { ok: status < 400, status, json: async () => reply.json }
  }) as unknown as typeof fetch
}

const HT_TRACK = {
  id: '14818884',
  title: 'AFRICA ON SHUFFLE',
  permalink: 'freestyle-travis-mix-6',
  duration: '3390',
  genre: 'Ambient',
  release_date: '2026-12-22 21:00:48',
  stream_url: 'https://hearthis.app/travisdeejay-0z/freestyle-travis-mix-6/listen/?s=Yzx',
  artwork_url: 'https://img.hearthis.at/8/7/3/_/uploads/9891582/image_track/14818884/w500_h500.jpg',
  user: { permalink: 'travisdeejay-0z', username: 'travis_deejay' }
}

test('HearThis.at: search pages through the API and keeps only tracks that stream', async () => {
  stubFetch([[/\/search\//, { json: [HT_TRACK, { ...HT_TRACK, permalink: 'gone', stream_url: undefined }] }]])
  const page = (await hearthis.search({ query: 'africa & co', page: 2, options: {} })) as {
    results: unknown[]
    hasMore: boolean
  }
  assert.equal(requested[0], 'https://api-v2.hearthis.at/search/?t=africa%20%26%20co&page=2&count=20')
  assert.equal(page.hasMore, false)
  const results = sanitizeStreamResults(page.results, manifestOf('hearthis'))
  assert.equal(results.length, 1)
  assert.deepEqual(
    [results[0].ref, results[0].kind, results[0].title, results[0].artist, results[0].year, results[0].tags],
    [
      '{"id":"travisdeejay-0z/freestyle-travis-mix-6"}',
      'song',
      'AFRICA ON SHUFFLE',
      'travis_deejay',
      '2026',
      ['Ambient']
    ]
  )
})

test('HearThis.at: browse reads the feed, and open asks for the track again for a fresh stream address', async () => {
  stubFetch([[/\/feed\/\?type=new&/, { json: [HT_TRACK] }]])
  await hearthis.browse({ category: 'new', options: {} })
  assert.equal(requested[0], 'https://api-v2.hearthis.at/feed/?type=new&page=1&count=20')

  stubFetch([[/travisdeejay-0z\/freestyle-travis-mix-6\/$/, { json: HT_TRACK }]])
  const album = sanitizeStreamAlbum(
    await hearthis.open({ id: 'travisdeejay-0z/freestyle-travis-mix-6', options: {} }),
    manifestOf('hearthis')
  )
  assert.equal(album.tracks[0].url, HT_TRACK.stream_url)
  assert.equal(album.tracks[0].duration, 3390)
  assert.equal(album.tracks[0].mime, 'audio/mpeg')

  stubFetch([[/.*/, { status: 503 }]])
  await assert.rejects(hearthis.search({ query: 'x', options: {} }), /503/)
})

const WM_PAGES = {
  '222': {
    pageid: 222,
    index: 2,
    title: 'File:Second_piece.ogg',
    imageinfo: [
      { url: 'https://upload.wikimedia.org/wikipedia/commons/b/bb/Second_piece.ogg', mime: 'application/ogg' }
    ]
  },
  '111': {
    pageid: 111,
    index: 1,
    title: 'File:Bach_-_Prelude_in_C.flac',
    imageinfo: [
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Bach_-_Prelude_in_C.flac',
        mime: 'audio/x-flac',
        duration: 141.6,
        extmetadata: {
          Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:Someone">Kimiko Ishizaka</a>' },
          DateTimeOriginal: { value: '2015-03-01' }
        }
      }
    ]
  },
  '333': { pageid: 333, index: 3, title: 'File:No_info.ogg' }
}

test('Wikimedia Commons: search keeps the ranking, names files plainly and reads the artist from the HTML', async () => {
  assert.equal(nameOf('File:Bach_-_Prelude_in_C.flac'), 'Bach - Prelude in C')
  stubFetch([
    [/commons\.wikimedia\.org\/w\/api\.php/, { json: { query: { pages: WM_PAGES }, continue: { gsroffset: 40 } } }]
  ])
  const page = (await wikimedia.search({ query: 'bach', page: 2, options: {} })) as {
    results: unknown[]
    hasMore: boolean
  }
  const url = new URL(requested[0])
  assert.equal(url.searchParams.get('gsrsearch'), 'filetype:audio bach')
  assert.equal(url.searchParams.get('gsroffset'), '20')
  assert.equal(page.hasMore, true)
  const results = sanitizeStreamResults(page.results, manifestOf('wikimedia-audio'))
  assert.deepEqual(
    results.map(r => [r.ref, r.title, r.artist, r.year, r.tags]),
    [
      ['{"id":"111"}', 'Bach - Prelude in C', 'Kimiko Ishizaka', '2015', ['FLAC']],
      ['{"id":"222"}', 'Second piece', undefined, undefined, ['OGG']]
    ]
  )
})

test('Wikimedia Commons: open plays the file from the upload server', async () => {
  stubFetch([[/pageids=111/, { json: { query: { pages: { '111': WM_PAGES['111'] } } } }]])
  const album = sanitizeStreamAlbum(await wikimedia.open({ id: '111', options: {} }), manifestOf('wikimedia-audio'))
  assert.equal(album.tracks[0].url, 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Bach_-_Prelude_in_C.flac')
  assert.equal(album.tracks[0].duration, 142)
  assert.equal(album.tracks[0].mime, 'audio/x-flac')

  stubFetch([[/pageids=222/, { json: { query: { pages: { '222': WM_PAGES['222'] } } } }]])
  const ogg = await wikimedia.open({ id: '222', options: {} })
  assert.equal(ogg.tracks[0].mime, undefined)

  await assert.rejects(wikimedia.open({ id: '1|2', options: {} }), /isn’t a Wikimedia Commons file/)
  stubFetch([[/pageids=9/, { json: { query: { pages: { '9': { pageid: 9, missing: '' } } } } }]])
  await assert.rejects(wikimedia.open({ id: '9', options: {} }), /no longer on Wikimedia Commons/)
})

const KH_ALBUM = 'https://downloads.khinsider.com/game-soundtracks/album/zelda-ost'
const KH_FILE = 'https://lambda.vgmtreasurechest.com/soundtracks/zelda-ost/abc/01.%20Title.flac'

test('KHInsider: durations and the file pick prefer FLAC', () => {
  assert.equal(seconds('3:25'), 205)
  assert.equal(seconds('1:02:03'), 3723)
  assert.equal(seconds('n/a'), undefined)
  assert.deepEqual(pickFile({ flac: KH_FILE, mp3: 'https://x/a.mp3' }), { url: KH_FILE, flac: true })
  assert.deepEqual(pickFile({ directUrl: 'https://x/a.flac?y=1' }), { url: 'https://x/a.flac?y=1', flac: true })
  assert.deepEqual(pickFile({ directUrl: 'https://x/a.mp3' }), { url: 'https://x/a.mp3', flac: false })
  assert.equal(pickFile({}), undefined)
})

test('KHInsider: search finds albums, open lists the tracks at once, and resolve finds a track’s file', async () => {
  stubFetch([
    [
      /\/api\/search\?q=zelda/,
      {
        json: {
          items: [
            { id: '/game-soundtracks/album/zelda-ost', title: 'Zelda OST', icon: 'https://vgmtreasurechest.com/a.jpg' },
            { title: 'No address' }
          ]
        }
      }
    ]
  ])
  const found = sanitizeStreamResults(await khinsider.search({ query: 'zelda', options: {} }), manifestOf('khinsider'))
  assert.deepEqual(
    found.map(r => [r.ref, r.kind, r.title]),
    [[JSON.stringify({ id: KH_ALBUM }), undefined, 'Zelda OST']]
  )

  const TITLE = `${KH_ALBUM}/01.%2520Title.mp3`
  stubFetch([
    [
      /\/api\/album\?/,
      {
        json: {
          name: 'Zelda OST',
          composers: ['Koji Kondo'],
          coverUrl: 'https://vgmtreasurechest.com/cover.jpg',
          availableFormats: ['MP3', 'FLAC'],
          tracks: [
            { url: TITLE, title: 'Title', duration: '2:05' },
            { url: `${KH_ALBUM}/02.%2520Field.mp3`, title: 'Field', duration: '3:00' },
            { title: 'No page' }
          ]
        }
      }
    ]
  ])
  const album = sanitizeStreamAlbum(await khinsider.open({ id: KH_ALBUM, options: {} }), manifestOf('khinsider'))
  assert.equal(requested.length, 1, 'one request, however long the album')
  assert.equal(new URL(requested[0]).searchParams.get('url'), KH_ALBUM)
  assert.deepEqual(
    album.tracks.map(t => [t.title, t.artist, t.ref, t.url, t.format, t.duration]),
    [
      ['Title', 'Koji Kondo', TITLE, undefined, 'FLAC', 125],
      ['Field', 'Koji Kondo', `${KH_ALBUM}/02.%2520Field.mp3`, undefined, 'FLAC', 180]
    ]
  )
  assert.equal(album.coverUrl, 'https://vgmtreasurechest.com/cover.jpg')

  stubFetch([
    [/Title/, { json: { flac: KH_FILE, mp3: 'https://lambda.vgmtreasurechest.com/a.mp3' } }],
    [/Field/, { json: { mp3: 'https://lambda.vgmtreasurechest.com/02.mp3' } }],
    [/Missing/, { json: {} }]
  ])
  const flac = sanitizeResolvedTrack(await khinsider.resolve({ ref: TITLE, options: {} }), manifestOf('khinsider'))
  assert.equal(new URL(requested[0]).searchParams.get('url'), TITLE)
  assert.deepEqual(flac, { url: KH_FILE, headers: undefined, mime: 'audio/flac' })
  const mp3 = await khinsider.resolve({ ref: `${KH_ALBUM}/02.%2520Field.mp3`, options: {} })
  assert.equal(mp3.mime, 'audio/mpeg')
  await assert.rejects(khinsider.resolve({ ref: `${KH_ALBUM}/03.Missing.mp3`, options: {} }), /no file/)
})
