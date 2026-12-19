import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSecretBox } from './secret-box.ts'

const key = () => crypto.getRandomValues(new Uint8Array(32))

test('round-trips a secret', () => {
  const box = createSecretBox(key())
  assert.equal(box.available(), true)
  assert.equal(box.decrypt(box.encrypt('api-key ✓')), 'api-key ✓')
})

test('two encryptions of the same text differ', () => {
  const box = createSecretBox(key())
  assert.notEqual(box.encrypt('same'), box.encrypt('same'))
})

test('a tampered ciphertext throws', () => {
  const box = createSecretBox(key())
  const bytes = Uint8Array.from(atob(box.encrypt('secret')), c => c.charCodeAt(0))
  bytes[bytes.length - 1] ^= 1
  assert.throws(() => box.decrypt(btoa(String.fromCharCode(...bytes))))
})

test('a different key cannot decrypt', () => {
  const cipher = createSecretBox(key()).encrypt('secret')
  assert.throws(() => createSecretBox(key()).decrypt(cipher))
})
