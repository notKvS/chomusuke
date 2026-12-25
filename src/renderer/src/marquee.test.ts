import assert from 'node:assert/strict'
import { test } from 'node:test'
import { marqueeSeconds } from './marquee.ts'

test('nothing to travel, no scroll', () => {
  assert.equal(marqueeSeconds(0), 0)
  assert.equal(marqueeSeconds(-5), 0)
})

test('one loop: the travel at a steady speed plus the pause at the start', () => {
  assert.equal(marqueeSeconds(51), 2)
  assert.equal(marqueeSeconds(255), 10)
})
