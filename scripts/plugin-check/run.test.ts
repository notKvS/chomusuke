// Offline tests for the daily plugin check: fake plugins and fake fetches only, never the network.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { HLS_MIME } from '../../src/core/hls.ts'
import { type PluginManifest, parseRepository } from '../../src/core/plugin-host/manifest.ts'
import { checkedPlugins, checkPlugin, QUERIES, runChecks, sandboxedFetch } from './run.ts'

const manifests = parseRepository(
  JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', 'plugins', 'index.json'), 'utf8')),
  'https://bundled.chomusuke.invalid/plugins/index.json'
)
const manifestOf = (id: string): PluginManifest => manifests.find(m => m.id === id)!

test('checks only chart, stream and archive plugins', () => {
  assert.deepEqual(
    checkedPlugins(manifests)
      .map(m => m.id)
      .sort(),
    [
      'spotify-charts',
      'youtube-music-charts',
      'apple-music-charts',
      'listenbrainz-charts',
      'live-music-archive',
      'jamendo',
      'free-music-archive',
      'netlabels',
      'great-78',
      'public-domain-classical',
      'national-jukebox',
      'audius',
      'soundcloud',
      'jiosaavn',
      'youtube-music',
      'hearthis',
      'wikimedia-audio',
      'khinsider'
    ].sort()
  )
})

test('every checked plugin that searches has a query', () => {
  for (const m of checkedPlugins(manifests)) if (m.type !== 'chart') assert.ok(QUERIES[m.id], m.id)
})

test('never loads a torrent-site plugin', async () => {
  const loaded: string[] = []
  const checked: string[] = []
  await runChecks(manifests, {
    load: async m => {
      loaded.push(m.id)
      return {}
    },
    check: async m => {
      checked.push(m.id)
      return []
    }
  })
  assert.equal(loaded.length, 18)
  assert.deepEqual(loaded, checked)
  const torrentSites = manifests.filter(m => !checkedPlugins(manifests).includes(m))
  assert.ok(torrentSites.some(m => m.id === 'the-pirate-bay'))
  for (const m of torrentSites) assert.ok(!loaded.includes(m.id) && !checked.includes(m.id), m.id)
})

test('sandboxedFetch refuses an undeclared host', async () => {
  let called = false
  const fetchImpl = sandboxedFetch(manifestOf('audius'), (async () => {
    called = true
    return new Response('x')
  }) as typeof fetch)
  await assert.rejects(fetchImpl('https://evil.example/x'))
  await assert.rejects(fetchImpl('http://api.audius.co/x'))
  await assert.rejects(fetchImpl('https://api.audius.co:8443/x'))
  assert.equal(called, false)
  await fetchImpl('https://api.audius.co/x')
  assert.equal(called, true)
})

test('sandboxedFetch maps X-Plugin-User-Agent', async () => {
  let seen: Headers | undefined
  const fetchImpl = sandboxedFetch(manifestOf('audius'), (async (_url: unknown, init?: RequestInit) => {
    seen = new Headers(init?.headers)
    return new Response('x')
  }) as typeof fetch)
  await fetchImpl('https://api.audius.co/x', {
    headers: { 'X-Plugin-User-Agent': 'plugin-agent', Origin: 'https://o' }
  })
  assert.equal(seen?.get('user-agent'), 'plugin-agent')
  assert.equal(seen?.get('x-plugin-user-agent'), null)
  assert.equal(seen?.get('origin'), null)
})

const searchResult = { id: 'a1', title: 'Album' }
const plainTrack = { title: 'Song', url: 'https://api-v2.soundcloud.com/t.mp3', mime: 'audio/mpeg' }

test("a stream plugin's empty search fails", async () => {
  const plugin = { search: async () => [], open: async () => assert.fail('opened without a result') }
  const results = await checkPlugin(manifestOf('soundcloud'), plugin, (async () =>
    assert.fail('no fetch')) as typeof fetch)
  const search = results.find(r => r.step === 'search')
  assert.equal(search?.kind, 'fail')
  assert.equal(
    results.some(r => r.step === 'open'),
    false
  )
})

test('a plain track is checked with a 1 KB range request', async () => {
  const plugin = {
    browse: async () => [searchResult],
    search: async () => [searchResult],
    open: async () => ({ tracks: [plainTrack] })
  }
  const calls: { url: string; range: string | null }[] = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), range: new Headers(init?.headers).get('range') })
    return new Response(new Uint8Array(1024), { status: 206, headers: { 'content-type': 'audio/mpeg' } })
  }) as typeof fetch
  const results = await checkPlugin(manifestOf('soundcloud'), plugin, fetchImpl)
  assert.deepEqual(
    results.map(r => `${r.step}:${r.kind}`),
    [`browse ${manifestOf('soundcloud').categories[0].id}:ok`, 'search:ok', 'open:ok', 'audio:ok']
  )
  assert.deepEqual(calls, [{ url: plainTrack.url, range: 'bytes=0-1023' }])
  assert.ok(
    results.every(r => r.kind === 'ok'),
    JSON.stringify(results)
  )
})

test('an HLS track is checked through its first piece', async () => {
  const hls = { title: 'Song', url: 'https://api-v2.soundcloud.com/pl.m3u8', mime: HLS_MIME }
  const plugin = { search: async () => [searchResult], open: async () => ({ tracks: [hls] }) }
  const playlist = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:5,\nseg0.m4s\n#EXT-X-ENDLIST\n'
  const calls: { url: string; range: string | null }[] = []
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), range: new Headers(init?.headers).get('range') })
    return String(url).endsWith('.m3u8')
      ? new Response(playlist, { headers: { 'content-type': HLS_MIME } })
      : new Response(new Uint8Array(1024), { status: 206 })
  }) as typeof fetch
  const results = await checkPlugin(manifestOf('soundcloud'), plugin, fetchImpl)
  assert.ok(
    results.every(r => r.kind === 'ok'),
    JSON.stringify(results)
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], { url: hls.url, range: null })
  assert.deepEqual(calls[1], { url: 'https://api-v2.soundcloud.com/init.mp4', range: 'bytes=0-1023' })
})

test('a track type the app drops fails the open step', async () => {
  const track = { ...plainTrack, mime: 'application/x-mpegURL' }
  const plugin = { search: async () => [searchResult], open: async () => ({ tracks: [track] }) }
  const results = await checkPlugin(
    manifestOf('soundcloud'),
    plugin,
    (async () => new Response(new Uint8Array(1024), { status: 206 })) as typeof fetch
  )
  const open = results.find(r => r.step === 'open')
  assert.equal(open?.kind, 'fail', JSON.stringify(results))
  assert.match(open?.detail ?? '', /application\/x-mpegURL/)
  assert.equal(
    results.some(r => r.step === 'audio' || r.step === 'hls'),
    false
  )
})

test('a live HLS playlist fails', async () => {
  const hls = { title: 'Song', url: 'https://api-v2.soundcloud.com/pl.m3u8', mime: HLS_MIME }
  const plugin = { search: async () => [searchResult], open: async () => ({ tracks: [hls] }) }
  const fetchImpl = (async () => new Response('#EXTM3U\n#EXTINF:5,\nseg0.m4s\n')) as typeof fetch
  const results = await checkPlugin(manifestOf('soundcloud'), plugin, fetchImpl)
  assert.equal(results.at(-1)?.kind, 'fail')
})

test("YouTube's “not a bot” wall is a warning, not a failure", async () => {
  const plugin = {
    search: async () => [searchResult],
    open: async () => {
      throw new Error('Sign in to confirm you’re not a bot')
    }
  }
  const results = await checkPlugin(manifestOf('youtube-music'), plugin, (async () =>
    assert.fail('no fetch')) as typeof fetch)
  assert.equal(results.find(r => r.step === 'open')?.kind, 'warn', JSON.stringify(results))
  assert.equal(
    results.some(r => r.kind === 'fail'),
    false
  )
})

test('any other open error still fails', async () => {
  const plugin = {
    search: async () => [searchResult],
    open: async () => {
      throw new Error('This video is unavailable')
    }
  }
  const results = await checkPlugin(manifestOf('youtube-music'), plugin, (async () =>
    assert.fail('no fetch')) as typeof fetch)
  assert.equal(results.find(r => r.step === 'open')?.kind, 'fail')
})

test('a step past the time limit fails', async () => {
  const plugin = { search: () => new Promise(() => {}) }
  const results = await checkPlugin(
    manifestOf('soundcloud'),
    plugin,
    (async () => new Response('x')) as typeof fetch,
    30
  )
  const search = results.find(r => r.step === 'search')
  assert.equal(search?.kind, 'fail')
  assert.match(search?.detail ?? '', /timed out/)
})

test('chart plugins are browsed in every category', async () => {
  const wanted = manifestOf('youtube-music-charts').categories.map(c => c.id)
  const seen: string[] = []
  const plugin = {
    browse: async ({ category }: { category: string }) => {
      seen.push(category)
      return [{ kind: 'song', title: 'T', artist: 'A' }]
    }
  }
  const results = await checkPlugin(manifestOf('youtube-music-charts'), plugin, (async () =>
    assert.fail()) as typeof fetch)
  assert.deepEqual(seen, wanted)
  assert.ok(results.every(r => r.kind === 'ok'))
})

test('the plugin runs with the sandboxed fetch as its global fetch, restored afterwards', async () => {
  const original = globalThis.fetch
  const plugin = {
    test: async () => {
      await fetch('https://api.audius.co/ping')
      return true
    },
    search: async () => [searchResult]
  }
  const urls: string[] = []
  const results = await checkPlugin(manifestOf('audius'), plugin, (async (url: unknown) => {
    urls.push(String(url))
    return new Response('x')
  }) as typeof fetch)
  assert.deepEqual(urls.slice(0, 1), ['https://api.audius.co/ping'])
  assert.equal(results[0].step, 'test')
  assert.equal(globalThis.fetch, original)
})
