import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { installNodePlatform } from '../main/platform.ts'
import { RecentAlbums, sanitizeRecent } from './recent.ts'

installNodePlatform()

const hash = (n: number) => n.toString(16).padStart(40, '0')
const entry = (n: number, extra: Record<string, unknown> = {}) => ({
  song: { infoHash: hash(n), key: 'track', title: `Song ${n}` },
  title: `Album ${n}`,
  single: false,
  ...extra
})

async function withRecent(run: (recent: RecentAlbums, file: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'chomusuke-recent-'))
  try {
    const file = path.join(dir, 'recent.json')
    const recent = new RecentAlbums(file)
    await recent.load()
    await run(recent, file)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('an entry needs a title and a song it can reopen from', () => {
  assert.equal(sanitizeRecent({ ...entry(1), title: '' }), undefined)
  assert.equal(sanitizeRecent({ ...entry(1), song: { infoHash: 'nope', key: 'k', title: 't' } }), undefined)
  assert.equal(sanitizeRecent(entry(1))?.song.magnet, `magnet:?xt=urn:btih:${hash(1)}`)
})

test('only https covers are kept', () => {
  assert.equal(
    sanitizeRecent(entry(1, { coverUrl: 'https://img.example/a.jpg' }))?.coverUrl,
    'https://img.example/a.jpg'
  )
  assert.equal(sanitizeRecent(entry(1, { coverUrl: 'http://127.0.0.1:1234/cover.jpg' }))?.coverUrl, undefined)
  assert.equal(sanitizeRecent(entry(1, { coverUrl: 'not a url' }))?.coverUrl, undefined)
})

test('reopening an album moves it to the front, once', async () => {
  await withRecent(async recent => {
    await recent.remember(entry(1))
    await recent.remember(entry(2))
    await recent.remember(entry(1))
    assert.deepEqual(
      recent.list().map(a => a.title),
      ['Album 1', 'Album 2']
    )
  })
})

test('the list survives a restart and is capped', async () => {
  await withRecent(async (recent, file) => {
    for (let n = 1; n <= 30; n++) await recent.remember(entry(n))
    const again = new RecentAlbums(file)
    await again.load()
    assert.equal(again.list().length, 24)
    assert.equal(again.list()[0].title, 'Album 30')
  })
})

test('clearing empties it', async () => {
  await withRecent(async (recent, file) => {
    await recent.remember(entry(1))
    await recent.clear()
    const again = new RecentAlbums(file)
    await again.load()
    assert.equal(again.list().length, 0)
  })
})
