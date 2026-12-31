import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addSearch, matchSearches } from './search-history.ts'

test('a search moves to the top, once, whatever its case; blank ones are ignored', () => {
  assert.deepEqual(addSearch(['daft punk', 'Muse'], '  Daft Punk '), ['Daft Punk', 'Muse'])
  assert.deepEqual(addSearch(['Muse'], '   '), ['Muse'])
  const many = Array.from({ length: 20 }, (_, i) => `search ${i}`)
  assert.equal(addSearch(many, 'new').length, 20)
  assert.equal(addSearch(many, 'new')[0], 'new')
})

test('suggestions start with what is typed, then contain it, and skip an exact match', () => {
  const list = ['Radiohead', 'The Radio Dept.', 'Daft Punk', 'radio']
  assert.deepEqual(matchSearches(list, 'radio'), ['Radiohead', 'The Radio Dept.'])
  assert.deepEqual(matchSearches(list, ''), list)
  assert.deepEqual(matchSearches(list, '', 2), ['Radiohead', 'The Radio Dept.'])
  assert.deepEqual(matchSearches(list, 'zzz'), [])
})
