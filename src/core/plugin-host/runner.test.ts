import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runnerSource } from './runner.ts'

test('the runner imports the code from the expression it is given', () => {
  assert.ok(runnerSource('__pluginCode').includes('await import(__pluginCode)'))
  assert.ok(runnerSource(JSON.stringify('blob:x')).includes('await import("blob:x")'))
})

/** Runs the runner in this process, with `self` as the worker scope and a fake network that waits until aborted. */
async function startRunner(pluginCode: string) {
  const scope = globalThis as unknown as Record<string, unknown>
  const saved = { self: scope.self, fetch: scope.fetch, postMessage: scope.postMessage, onmessage: scope.onmessage }
  const sent: Array<{ id: number; ok: boolean; value?: unknown }> = []
  const requests: Array<{ url: string; signal?: AbortSignal | null }> = []
  scope.self = globalThis
  scope.postMessage = (message: (typeof sent)[number]) => sent.push(message)
  scope.fetch = (input: string, init?: RequestInit) => {
    requests.push({ url: String(input), signal: init?.signal })
    return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)))
  }
  const unique = `// ${Math.random()}`
  const codeUrl = `data:text/javascript,${encodeURIComponent(`${pluginCode}\n${unique}`)}`
  await import(`data:text/javascript,${encodeURIComponent(`${runnerSource(JSON.stringify(codeUrl))}\n${unique}`)}`)
  const post = (data: unknown) => (scope.onmessage as (event: { data: unknown }) => void)({ data })
  const restore = () => Object.assign(scope, saved)
  return { sent, requests, post, restore }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test('a cancelled call’s downloads stop, unless another running call started them too', async () => {
  const runner = await startRunner(`export default {
    search: async ({ query }) => (await fetch('https://example.org/' + query)).json()
  }`)
  try {
    assert.deepEqual(runner.sent, [{ id: 0, ok: true }])
    runner.post({ id: 1, method: 'search', args: { query: 'a' } })
    await settle()
    runner.post({ id: 1, cancel: true })
    await settle()
    assert.equal(runner.requests[0].signal?.aborted, true)
    assert.deepEqual(runner.sent[1], { id: 1, ok: false, error: 'Cancelled' })

    // Call 3's fetch starts while call 2 runs too, so it belongs to both: cancelling 2 alone leaves it going.
    runner.post({ id: 2, method: 'search', args: { query: 'b' } })
    runner.post({ id: 3, method: 'search', args: { query: 'c' } })
    await settle()
    runner.post({ id: 2, cancel: true })
    await settle()
    assert.equal(runner.requests[1].signal?.aborted, true)
    assert.equal(runner.requests[2].signal?.aborted, false)
    runner.post({ id: 3, cancel: true })
    await settle()
    assert.equal(runner.requests[2].signal?.aborted, true)
  } finally {
    runner.restore()
  }
})

test('a ping is answered without reaching the plugin', async () => {
  const runner = await startRunner(`export default { search: async () => [] }`)
  try {
    runner.post({ id: 7, method: 'ping' })
    assert.deepEqual(runner.sent.at(-1), { id: 7, ok: true, value: true })
  } finally {
    runner.restore()
  }
})
