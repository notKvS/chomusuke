import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLyricsApi } from './lyrics.ts'

test('a query without a title is refused', async () => {
  const api = createLyricsApi({ userAgent: 'Chomusuke/test' })
  assert.deepEqual(await api.getLyrics({ title: '   ', artist: 'Artist' }), {
    ok: false,
    error: 'That song has no title to look up.'
  })
})
