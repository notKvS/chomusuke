import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TAB_TITLES, TABS, tabOf } from './tabs.ts'

test('five tabs, in order, with their icons and names', () => {
  assert.deepEqual(
    TABS.map(t => [t.tab, t.icon, t.label]),
    [
      ['home', 'home', 'Home'],
      ['search', 'search', 'Search'],
      ['explore', 'explore', 'Explore'],
      ['library', 'library', 'Library'],
      ['settings', 'settings', 'Settings']
    ]
  )
  assert.equal(TAB_TITLES.settings, 'Settings')
})

test('every settings page belongs to the Settings tab', () => {
  for (const section of ['general', 'appearance', 'charts', 'plugins', 'sharing', 'backup', 'updates'] as const)
    assert.equal(tabOf({ kind: 'settings', section }), 'settings')
})

test('queue, liked, saved and playlists stay under Library', () => {
  assert.equal(tabOf({ kind: 'queue' }), 'library')
  assert.equal(tabOf({ kind: 'liked' }), 'library')
  assert.equal(tabOf({ kind: 'saved' }), 'library')
  assert.equal(tabOf({ kind: 'playlist', id: 'p' }), 'library')
})

test('tab roots map to themselves; albums to none', () => {
  for (const kind of ['home', 'explore', 'library'] as const) assert.equal(tabOf({ kind }), kind)
  assert.equal(tabOf({ kind: 'album', infoHash: 'h' }), undefined)
})

test('the search page and its results belong to the Search tab', () => {
  assert.equal(tabOf({ kind: 'search', query: '' }), 'search')
  assert.equal(tabOf({ kind: 'search', query: 'x' }), 'search')
})

test('the settings list belongs to the Settings tab', () => {
  assert.equal(tabOf({ kind: 'settings' }), 'settings')
})
