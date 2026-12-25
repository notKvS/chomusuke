import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ellipsize } from './format.ts'

test('short text is left alone', () => {
  assert.equal(ellipsize('Last Christmas', 10 + 4), 'Last Christmas')
})

test('long text is cut at a word, with an ellipsis', () => {
  assert.equal(ellipsize('All I Want For Christmas Is You (Album Version)', 24), 'All I Want For Christmas…')
})

test('one long word is cut mid-word', () => {
  assert.equal(ellipsize('Supercalifragilisticexpialidocious', 10), 'Supercalif…')
})
