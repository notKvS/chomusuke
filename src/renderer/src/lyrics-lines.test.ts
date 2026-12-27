import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineDistance } from './lyrics-lines.ts'

test('lines are counted away from the one being sung, either way', () => {
  assert.equal(lineDistance(4, 4), 0)
  assert.equal(lineDistance(3, 4), 1)
  assert.equal(lineDistance(6, 4), 2)
})

test('the fading stops five lines out', () => {
  assert.equal(lineDistance(20, 4), 5)
})

test('before the first line is sung, lines count from the top', () => {
  assert.equal(lineDistance(0, -1), 1)
  assert.equal(lineDistance(2, -1), 3)
})
