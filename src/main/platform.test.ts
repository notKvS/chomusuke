import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { nodeFiles } from './platform.ts'

const tempDir = () => mkdtemp(path.join(tmpdir(), 'chomusuke-platform-'))

test('readText is undefined for a file that does not exist', async () => {
  assert.equal(await nodeFiles.readText(path.join(await tempDir(), 'missing.json')), undefined)
})

// Anything but "not there" must throw: json-file treats a throw as a damaged file, undefined as a first run.
test('readText throws when the path cannot be read as a file', async () => {
  await assert.rejects(nodeFiles.readText(await tempDir()))
})

test('writeText then readText round-trips the text', async () => {
  const file = path.join(await tempDir(), 'a.json')
  await nodeFiles.writeText(file, 'héllo')
  assert.equal(await nodeFiles.readText(file), 'héllo')
})

test('makeDir creates missing parents and accepts an existing folder', async () => {
  const dir = path.join(await tempDir(), 'a', 'b', 'c')
  await nodeFiles.makeDir(dir)
  await nodeFiles.makeDir(dir)
  assert.ok((await stat(dir)).isDirectory())
})

test('remove accepts a file that is already gone', async () => {
  await nodeFiles.remove(path.join(await tempDir(), 'gone.js'))
})

test('copy keeps the source and rename moves it', async () => {
  const dir = await tempDir()
  const [a, b, c] = ['a', 'b', 'c'].map(name => path.join(dir, name))
  await nodeFiles.writeText(a, 'x')
  await nodeFiles.copy(a, b)
  await nodeFiles.rename(a, c)
  assert.equal(await nodeFiles.readText(a), undefined)
  assert.equal(await nodeFiles.readText(b), 'x')
  assert.equal(await nodeFiles.readText(c), 'x')
})
