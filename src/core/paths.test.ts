import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baseName, dirName, joinPath } from './paths.ts'

test('joinPath adds parts to a Windows path with a forward slash', () => {
  assert.equal(joinPath('C:\\Users\\me', 'plugins'), 'C:\\Users\\me/plugins')
})

test('joinPath collapses separators where parts meet', () => {
  assert.equal(joinPath('/data/', '/plugins', 'a.js'), '/data/plugins/a.js')
})

test('dirName and baseName split on either separator', () => {
  assert.equal(dirName('C:\\Users\\me\\providers.json'), 'C:\\Users\\me')
  assert.equal(dirName('/data/providers.json'), '/data')
  assert.equal(baseName('C:\\Users\\me\\providers.json'), 'providers.json')
  assert.equal(baseName('/data/library.json'), 'library.json')
})
