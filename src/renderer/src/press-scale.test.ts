import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pressScale } from './press-scale.ts'

test('small buttons dip the most, by a fixed limit', () => {
  assert.equal(pressScale(40, 40), 0.92)
})

test('big pressables dip by a few pixels, not a fraction of their size', () => {
  assert.equal(pressScale(400, 300), 0.98)
})

test('an element with no size is left alone', () => {
  assert.equal(pressScale(0, 0), 1)
})
