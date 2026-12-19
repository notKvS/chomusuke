import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchJson } from './http.ts'
import { installedPlatform, installPlatform } from './platform.ts'

test('capped fetches use the installed platform fetch', async () => {
  const previous = installedPlatform()
  const seen: string[] = []
  const recording = (async (input: string | URL | Request) => {
    seen.push(String(input))
    return new Response('{"a":1}')
  }) as typeof fetch
  installPlatform({ files: {} as never, logger: () => ({}) as never, fetch: recording })
  try {
    assert.deepEqual(await fetchJson('https://example.test/x', { maxBytes: 100, timeoutMs: 1000 }), { a: 1 })
    assert.deepEqual(seen, ['https://example.test/x'])
  } finally {
    if (previous) installPlatform(previous)
  }
})
