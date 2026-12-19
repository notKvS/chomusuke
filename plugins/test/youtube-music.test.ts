// Offline tests for the YouTube Music plugin. The search and player answers in fixtures/youtube-music/ were recorded
// from YouTube on 2026-12-19 (a music search, and the player answer of the IOS client, both without a login).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, test } from 'node:test'
import {
  type PluginManifest,
  parseRepository,
  sanitizeStreamAlbum,
  sanitizeStreamResults
} from '../../src/core/plugin-host/manifest.ts'
import plugin, {
  checkLink,
  findPlayable,
  IDENTITIES,
  type Identity,
  sandboxFetch,
  visitorFromPage,
  visitorFromServiceWorker
} from '../src/youtube-music.ts'

const [manifest]: PluginManifest[] = parseRepository(
  JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'index.json'), 'utf8')).filter(
    (m: { id: string }) => m.id === 'youtube-music'
  ),
  'https://example.org/index.json'
)

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, 'fixtures', 'youtube-music', name), 'utf8')

const realFetch = globalThis.fetch
const realIdentities = [...IDENTITIES]
afterEach(() => {
  globalThis.fetch = realFetch
  IDENTITIES.splice(0, IDENTITIES.length, ...realIdentities)
})

const json = (body: string) => new Response(body, { headers: { 'content-type': 'application/json' } })

test('the wrapper hands the host a plain URL and renames the headers a worker may not set', async () => {
  let seen: { url: unknown; headers: Headers } | undefined
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen = { url, headers: new Headers(init?.headers) }
    return new Response('ok')
  }) as typeof fetch
  await sandboxFetch(
    new Request('https://www.youtube.com/x', {
      headers: { 'User-Agent': 'ua', Origin: 'o', Referer: 'r', 'X-Goog-Visitor-Id': 'v' }
    })
  )
  assert.equal(seen?.url, 'https://www.youtube.com/x')
  assert.equal(seen?.headers.get('x-plugin-user-agent'), 'ua')
  assert.equal(seen?.headers.get('x-plugin-origin'), 'o')
  assert.equal(seen?.headers.get('x-plugin-referer'), 'r')
  assert.equal(seen?.headers.get('x-goog-visitor-id'), 'v')
  assert.equal(seen?.headers.get('user-agent'), null)

  // The headers of the call win over those of the request, and may come as an array or an object.
  await sandboxFetch('https://www.youtube.com/y', { headers: [['user-agent', 'ua2']] })
  assert.equal(seen?.headers.get('x-plugin-user-agent'), 'ua2')
  await sandboxFetch(new Request('https://www.youtube.com/z', { headers: { 'User-Agent': 'old' } }), {
    headers: { 'USER-AGENT': 'new' }
  })
  assert.equal(seen?.headers.get('x-plugin-user-agent'), 'new')
})

test('the wrapper keeps the method and the body of a Request', async () => {
  let seen: { method?: string; body?: unknown } = {}
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    seen = { method: init?.method, body: init?.body }
    return new Response('ok')
  }) as typeof fetch
  await sandboxFetch(new Request('https://www.youtube.com/x', { method: 'POST', body: '{"a":1}' }))
  assert.equal(seen.method, 'POST')
  assert.equal(new TextDecoder().decode(seen.body as ArrayBuffer), '{"a":1}')
})

test('search parses songs', async () => {
  const asked: string[] = []
  globalThis.fetch = (async (url: string) => {
    asked.push(String(url))
    return /\/youtubei\/v1\/search/.test(String(url)) ? json(fixture('search.json')) : new Response('', { status: 404 })
  }) as typeof fetch
  const { results, hasMore } = (await plugin.search({ query: 'daft punk get lucky', options: {} })) as {
    results: Array<{ id: string; title: string; artist?: string; artwork?: string }>
    hasMore: boolean
  }
  assert.equal(hasMore, false)
  assert.ok(results.length >= 10)
  assert.deepEqual(
    [results[0].id, results[0].title, results[0].artist],
    [
      '4D7u5KF7SP8',
      'Get Lucky (feat. Pharrell Williams and Nile Rodgers)',
      'Daft Punk, Pharrell Williams, Nile Rodgers'
    ]
  )
  assert.match(results[0].artwork ?? '', /^https:\/\/yt3\.googleusercontent\.com\/.*=w544-h544/)
  assert.equal(sanitizeStreamResults(results, manifest).length, results.length)
  assert.ok(
    asked.every(url => ['music.youtube.com', 'www.youtube.com'].includes(new URL(url).host)),
    asked.join(' ')
  )
})

test('test() says when a search finds no songs', async () => {
  const empty = JSON.parse(fixture('search.json'))
  empty.contents.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents = []
  globalThis.fetch = (async () => json(JSON.stringify(empty))) as typeof fetch
  await assert.rejects(plugin.test(), /no songs/)
})

const link = (url: string) => ({ url, mime: 'audio/mp4', details: {} })

test('falls back to the next identity', async () => {
  const identities: Identity[] = [
    { name: 'one', attempt: async () => undefined },
    { name: 'two', attempt: async () => link('https://a.googlevideo.com/2') }
  ]
  const found = await findPlayable('id', identities, async () => true)
  assert.equal(found.url, 'https://a.googlevideo.com/2')
})

test('skips a link that fails the check', async () => {
  const identities: Identity[] = [
    { name: 'one', attempt: async () => link('https://a.googlevideo.com/1') },
    { name: 'two', attempt: async () => link('https://a.googlevideo.com/2') }
  ]
  const found = await findPlayable('id', identities, async url => url.endsWith('/2'))
  assert.equal(found.url, 'https://a.googlevideo.com/2')
})

test('gives up on a slow identity', async () => {
  const identities: Identity[] = [
    { name: 'slow', attempt: () => new Promise(() => {}) },
    { name: 'two', attempt: async () => link('https://a.googlevideo.com/2') }
  ]
  const started = Date.now()
  const found = await findPlayable('id', identities, async () => true, {
    perAttemptMs: 50,
    totalMs: 1000,
    maxAttempts: 4
  })
  assert.equal(found.url, 'https://a.googlevideo.com/2')
  assert.ok(Date.now() - started < 500)
})

test('hands each attempt a signal that fires when its time is up', async () => {
  let fired = false
  const identities: Identity[] = [
    {
      name: 'slow',
      attempt: (_id, signal) => new Promise(() => signal.addEventListener('abort', () => (fired = true)))
    },
    { name: 'two', attempt: async () => link('https://a.googlevideo.com/2') }
  ]
  await findPlayable('id', identities, async () => true, { perAttemptMs: 30, totalMs: 1000, maxAttempts: 4 })
  assert.equal(fired, true)
})

test('the check has a time of its own, and a link whose check hangs is given up on', async () => {
  const slow = (name: string): Identity => ({
    name,
    attempt: () => new Promise(resolve => setTimeout(() => resolve(link(`https://a.googlevideo.com/${name}`)), 40))
  })
  const budget = { perAttemptMs: 60, totalMs: 1000, maxAttempts: 4 }
  // Asking (40 ms) and checking (40 ms) don't have to fit in 60 ms together.
  const found = await findPlayable('id', [slow('a')], () => new Promise(r => setTimeout(() => r(true), 40)), budget)
  assert.equal(found.url, 'https://a.googlevideo.com/a')
  // A check that never answers costs its own 60 ms, and the next identity is tried.
  const found2 = await findPlayable(
    'id',
    [slow('a'), slow('b')],
    url => (url.endsWith('/a') ? new Promise(() => {}) : Promise.resolve(true)),
    budget
  )
  assert.equal(found2.url, 'https://a.googlevideo.com/b')
})

test('stops at the total budget, with the last reason', async () => {
  const hang = (name: string): Identity => ({ name, attempt: () => new Promise(() => {}) })
  const started = Date.now()
  await assert.rejects(
    findPlayable('id', [hang('a'), hang('b'), hang('c')], async () => true, {
      perAttemptMs: 4000,
      totalMs: 120,
      maxAttempts: 4
    }),
    /didn’t answer in time/
  )
  assert.ok(Date.now() - started < 300)
})

test('stops after the attempts allowed', async () => {
  let asked = 0
  const never: Identity = {
    name: 'never',
    attempt: async () => {
      asked++
      return undefined
    }
  }
  await assert.rejects(
    findPlayable('id', [never, never, never, never, never, never], async () => true, {
      perAttemptMs: 100,
      totalMs: 1000,
      maxAttempts: 4
    }),
    /no audio link/
  )
  assert.equal(asked, 4)
})

test('an identity that throws gives its reason, and the next one is tried', async () => {
  const bad: Identity = {
    name: 'bad',
    attempt: async () => {
      throw new Error('Sign in to confirm you’re not a bot')
    }
  }
  await assert.rejects(
    findPlayable('id', [bad], async () => true),
    /Sign in to confirm/
  )
  const found = await findPlayable(
    'id',
    [bad, { name: 'ok', attempt: async () => link('https://a.googlevideo.com/3') }],
    async () => true
  )
  assert.equal(found.url, 'https://a.googlevideo.com/3')
})

test('checkLink asks for the first kilobyte and accepts audio only', async () => {
  const asked: Array<{ url: string; headers: Headers }> = []
  const answer = (status: number, type: string) => {
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      asked.push({ url, headers: new Headers(init?.headers) })
      return new Response('x', { status, headers: { 'content-type': type } })
    }) as typeof fetch
  }
  answer(206, 'audio/mp4')
  assert.equal(await checkLink('https://a.googlevideo.com/v', { 'User-Agent': 'ua' }), true)
  assert.equal(asked[0].url, 'https://a.googlevideo.com/v')
  assert.equal(asked[0].headers.get('range'), 'bytes=0-1023')
  assert.equal(asked[0].headers.get('x-plugin-user-agent'), 'ua')
  answer(200, 'video/mp4')
  assert.equal(await checkLink('https://a.googlevideo.com/v'), true)
  answer(200, 'text/html')
  assert.equal(await checkLink('https://a.googlevideo.com/v'), false)
  answer(403, 'audio/mp4')
  assert.equal(await checkLink('https://a.googlevideo.com/v'), false)

  // A long file (its size is in the link) also has to answer for its last kilobyte; a link that serves only the first
  // megabyte doesn't.
  const longFile = (tail: number) => {
    asked.length = 0
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      asked.push({ url, headers })
      return new Response('x', {
        status: headers.get('range') === 'bytes=0-1023' ? 206 : tail,
        headers: { 'content-type': 'audio/mp4' }
      })
    }) as typeof fetch
  }
  longFile(206)
  assert.equal(await checkLink('https://a.googlevideo.com/v?clen=5983881'), true)
  assert.equal(asked[1].headers.get('range'), 'bytes=5982857-5983880')
  longFile(403)
  assert.equal(await checkLink('https://a.googlevideo.com/v?clen=5983881'), false)
  assert.equal(await checkLink('https://a.googlevideo.com/v?clen=500000'), true)
  globalThis.fetch = (async () => {
    throw new TypeError('network down')
  }) as typeof fetch
  assert.equal(await checkLink('https://a.googlevideo.com/v'), false)
})

test('the IOS identity picks the best plain audio link of the recorded player answer', async () => {
  globalThis.fetch = (async (url: string) =>
    /\/youtubei\/v1\/player/.test(String(url))
      ? json(fixture('player-ios.json'))
      : new Response('', { status: 404 })) as typeof fetch
  const ios = IDENTITIES[0]
  assert.equal(ios.name, 'IOS')
  const found = await ios.attempt('4D7u5KF7SP8', new AbortController().signal)
  assert.ok(found)
  assert.match(found.url, /^https:\/\/[^/]+\.googlevideo\.com\/videoplayback\?/)
  assert.equal(found.mime, 'audio/mp4')
  assert.match(found.url, /itag=140/)
  assert.deepEqual(
    [found.details.title, found.details.author, found.details.lengthSeconds],
    ['Get Lucky (feat. Pharrell Williams and Nile Rodgers)', 'Daft Punk - Topic', 370]
  )
  assert.match(found.details.thumbnail ?? '', /^https:\/\//)
})

test('the visitor id comes from the service worker data, or else from the page', () => {
  assert.equal(
    visitorFromServiceWorker(
      `)]}'\n[[null,null,[[[null,null,null,null,null,null,null,null,null,null,null,null,null,"Cgt2aXNpdG9y"]]]]]`
    ),
    'Cgt2aXNpdG9y'
  )
  assert.equal(visitorFromServiceWorker('not json'), undefined)
  assert.equal(visitorFromPage('x,"VISITOR_DATA":"Cgt2aXNpdG9y%3D%3D",y'), 'Cgt2aXNpdG9y%3D%3D')
  assert.equal(visitorFromPage('nothing'), undefined)
})

test('a VISIONOS identity asks the player as that app, with the visitor id of a browser session', async () => {
  const asked: Array<{
    url: string
    headers: Headers
    body: { context: { client: Record<string, string> }; videoId: string }
  }> = []
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push({
      url,
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : { context: { client: {} }, videoId: '' }
    })
    if (/sw\.js_data/.test(url))
      return new Response(
        `)]}'\n[[null,null,[[[null,null,null,null,null,null,null,null,null,null,null,null,null,"VISITORID"]]]]]`
      )
    if (/\/youtubei\/v1\/player/.test(url)) return json(JSON.stringify(PLAYABLE))
    return new Response('', { status: 404 })
  }) as typeof fetch
  const visionOs = IDENTITIES.find(i => i.name === 'VISIONOS 0.1')
  assert.ok(visionOs)
  const found = await visionOs.attempt('abc123', new AbortController().signal)
  const player = asked.find(r => r.url.includes('/v1/player'))
  assert.ok(player)
  assert.equal(player.body.context.client.clientName, 'VISIONOS')
  assert.equal(player.body.context.client.clientVersion, '0.1')
  assert.equal(player.body.context.client.visitorData, 'VISITORID')
  assert.equal(player.body.videoId, 'abc123')
  assert.equal(player.headers.get('x-goog-visitor-id'), 'VISITORID')
  assert.equal(player.headers.get('x-youtube-client-name'), '101')
  assert.match(player.headers.get('x-plugin-user-agent') ?? '', /^Mozilla\/5\.0 \(Macintosh/)
  assert.equal(player.headers.get('x-plugin-origin'), 'https://music.youtube.com')
  assert.deepEqual(
    [found?.url, found?.mime, found?.details.title, found?.details.lengthSeconds],
    ['https://rr1---sn-x.googlevideo.com/videoplayback?itag=140', 'audio/mp4', 'Get Lucky', 369]
  )
  // YouTube's reason is what the caller gets when there is no link.
  globalThis.fetch = (async (url: string) =>
    /sw\.js_data/.test(url)
      ? new Response(`)]}'\n[[null,null,[[[null,null,null,null,null,null,null,null,null,null,null,null,null,"V"]]]]]`)
      : json(JSON.stringify({ playabilityStatus: { reason: 'Video unavailable' } }))) as typeof fetch
  await assert.rejects(visionOs.attempt('abc123', new AbortController().signal), /Video unavailable/)
})

const PLAYABLE = {
  videoDetails: {
    title: 'Get Lucky',
    author: 'Daft Punk - Topic',
    lengthSeconds: '369',
    thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/abc123/hq.jpg' }] }
  },
  streamingData: {
    adaptiveFormats: [
      {
        url: 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=140',
        mimeType: 'audio/mp4; codecs="mp4a.40.2"',
        bitrate: 129_000
      },
      {
        url: 'https://rr1---sn-x.googlevideo.com/videoplayback?n=abc&itag=251',
        mimeType: 'audio/webm',
        bitrate: 999_000
      }
    ]
  }
}

test('open builds the track', async () => {
  const stub: Identity = {
    name: 'stub',
    attempt: async () => ({
      url: 'https://rr1---sn-x.googlevideo.com/videoplayback?itag=140',
      mime: 'audio/mp4',
      details: {
        title: 'Get Lucky',
        author: 'Daft Punk - Topic',
        lengthSeconds: 369,
        thumbnail: 'https://i.ytimg.com/vi/abc123/hq.jpg'
      }
    })
  }
  IDENTITIES.splice(0, IDENTITIES.length, stub)
  globalThis.fetch = (async () =>
    new Response('x', { status: 206, headers: { 'content-type': 'audio/mp4' } })) as typeof fetch
  const opened = sanitizeStreamAlbum(await plugin.open({ id: 'abc123', options: {} }), manifest)
  assert.equal(opened.title, 'Get Lucky')
  assert.equal(opened.artist, 'Daft Punk')
  assert.equal(opened.coverUrl, 'https://i.ytimg.com/vi/abc123/hq.jpg')
  assert.deepEqual(
    [opened.tracks[0].url, opened.tracks[0].mime, opened.tracks[0].format, opened.tracks[0].duration],
    ['https://rr1---sn-x.googlevideo.com/videoplayback?itag=140', 'audio/mp4', 'M4A', 369]
  )

  IDENTITIES.splice(0, IDENTITIES.length, {
    ...stub,
    attempt: async () => ({ ...(await stub.attempt('x', new AbortController().signal))!, mime: 'audio/webm' })
  })
  assert.equal((await plugin.open({ id: 'abc123', options: {} })).tracks[0].format, 'OPUS')
})
