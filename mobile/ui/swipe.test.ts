import assert from 'node:assert/strict'
import { test } from 'node:test'
import { swipeAction } from './swipe.ts'

const both = { hasNext: true, hasPrev: true }

test('a swipe to the left plays the next song, to the right the previous one', () => {
  assert.equal(swipeAction(-120, 360, both), 'next')
  assert.equal(swipeAction(120, 360, both), 'prev')
})

test('a short drag springs back', () => {
  assert.equal(swipeAction(-40, 360, both), null)
  assert.equal(swipeAction(40, 360, both), null)
})

test('a small cover needs a quarter of its width, not the full distance', () => {
  assert.equal(swipeAction(-60, 200, both), 'next')
})

test('nothing to go to, nothing happens', () => {
  assert.equal(swipeAction(-120, 360, { hasNext: false, hasPrev: true }), null)
  assert.equal(swipeAction(120, 360, { hasNext: true, hasPrev: false }), null)
})
