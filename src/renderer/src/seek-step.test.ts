import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seekKeyDelta } from './seek-step.ts'

const key = (
  name: string,
  modifiers: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}
) => ({
  key: name,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...modifiers
})

test('arrow keys seek by the chosen step; modified arrows and other keys are left alone', () => {
  assert.equal(seekKeyDelta(key('ArrowLeft'), 15), -15)
  assert.equal(seekKeyDelta(key('ArrowRight'), 5), 5)
  assert.equal(seekKeyDelta(key('ArrowLeft', { altKey: true }), 10), null)
  assert.equal(seekKeyDelta(key('ArrowRight', { ctrlKey: true }), 10), null)
  assert.equal(seekKeyDelta(key('ArrowUp'), 10), null)
  assert.equal(seekKeyDelta(key(' '), 10), null)
})
