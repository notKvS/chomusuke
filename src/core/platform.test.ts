import assert from 'node:assert/strict'
import { test } from 'node:test'
import { logger } from './log.ts'
import { type FileStore, files, installPlatform, type Logger } from './platform.ts'

// Created at module load, before any platform exists: how every core module creates its logger.
const early = logger('early')

test('files() refuses to work before a platform is installed', () => {
  assert.throws(() => files(), /No file store installed/)
})

test('logging before a platform is installed does not throw', () => {
  early.debug('ignored')
  early.warn('goes to the console')
})

test('after install, files() is the installed store and early loggers forward to it', () => {
  const store = {} as FileStore
  const lines: Array<[string, string, unknown[]]> = []
  const sink = (scope: string): Logger => ({
    debug: (...a) => lines.push([scope, 'debug', a]),
    info: (...a) => lines.push([scope, 'info', a]),
    warn: (...a) => lines.push([scope, 'warn', a]),
    error: (...a) => lines.push([scope, 'error', a])
  })
  installPlatform({ files: store, logger: sink })

  assert.equal(files(), store)
  early.warn('hi', 1)
  assert.deepEqual(lines, [['early', 'warn', ['hi', 1]]])
})
