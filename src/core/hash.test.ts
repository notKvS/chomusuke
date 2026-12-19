import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { sha1Hex, sha256Hex } from './hash.ts'

test('sha256Hex matches the standard test vector', () => {
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('sha1Hex matches the standard test vector', () => {
  assert.equal(sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d')
})

// Saved plugin checksums and album ids were made with Node's hash of the UTF-8 text; they must still match.
test('sha256Hex hashes text as UTF-8, like Node did', () => {
  assert.equal(sha256Hex('é'), createHash('sha256').update('é').digest('hex'))
})
