import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultRegion, regionOf, retryRegion, storedCategory } from './explore-choice.ts'

const categories = [
  { id: 'top-videos', name: 'Top videos' },
  { id: 'daily-videos', name: 'Daily videos' }
]
const storage = (saved?: string) => ({ getItem: () => saved ?? null })

test('regionOf takes the region subtag of a locale, lower-cased', () => {
  assert.equal(regionOf('en-IN'), 'in')
  assert.equal(regionOf('hi_IN'), 'in')
  assert.equal(regionOf('en'), '')
})

test('defaultRegion keeps a country the chart already has', () => {
  assert.equal(defaultRegion({ current: 'us', worldwide: true }, 'in'), undefined)
})

test('defaultRegion starts from the device country when the chart has none', () => {
  assert.equal(defaultRegion({ current: '', worldwide: true }, 'in'), 'in')
})

test('defaultRegion ignores a country the charts do not list or a missing one', () => {
  assert.equal(defaultRegion({ current: '', worldwide: true }, 'zz'), undefined)
  assert.equal(defaultRegion({ current: '', worldwide: true }, ''), undefined)
})

test('storedCategory returns the saved tab when it exists', () => {
  assert.equal(storedCategory('yt', categories, storage('daily-videos')), 'daily-videos')
})

test('storedCategory follows an alias for a renamed tab', () => {
  assert.equal(storedCategory('yt', categories, storage('top-songs'), { 'top-songs': 'top-videos' }), 'top-videos')
})

test('storedCategory falls back to the first tab', () => {
  assert.equal(storedCategory('yt', categories, storage('top-songs')), 'top-videos')
  assert.equal(storedCategory('yt', categories, storage()), 'top-videos')
})

test('storedCategory reads the key of its source', () => {
  const keys: string[] = []
  storedCategory('yt', categories, {
    getItem: key => {
      keys.push(key)
      return null
    }
  })
  assert.deepEqual(keys, ['chomusuke.category.yt'])
})

test('retryRegion falls back to worldwide for a chart that has it', () => {
  assert.deepEqual(retryRegion({ current: '', worldwide: true }, true), { region: '' })
})

test('retryRegion falls back to the plugin setting for a chart without a worldwide list', () => {
  assert.deepEqual(retryRegion({ current: '', worldwide: false }, true), { region: undefined })
})

test('retryRegion does not retry a country the user picked', () => {
  assert.equal(retryRegion({ current: '', worldwide: true }, false), undefined)
})
