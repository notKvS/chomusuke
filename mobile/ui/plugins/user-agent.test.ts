import assert from 'node:assert/strict'
import { test } from 'node:test'
import { desktopUserAgent } from './user-agent.ts'

test('an Android WebView user agent becomes the desktop one with the same Chrome major', () => {
  const webView =
    'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36'
  assert.equal(
    desktopUserAgent(webView),
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36'
  )
})

test('a user agent with no Chrome version gets the fallback major', () => {
  const expected =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
  assert.equal(desktopUserAgent('nonsense'), expected)
  assert.equal(desktopUserAgent(''), expected)
})
