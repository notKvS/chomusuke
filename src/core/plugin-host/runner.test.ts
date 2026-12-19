import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runnerSource } from './runner.ts'

test('the runner imports the code from the expression it is given', () => {
  assert.ok(runnerSource('__pluginCode').includes('await import(__pluginCode)'))
  assert.ok(runnerSource(JSON.stringify('blob:x')).includes('await import("blob:x")'))
})
