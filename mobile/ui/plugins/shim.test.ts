import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PluginRequest, PluginResponse } from './proxy.ts'
import { installFetchShim, type ShimScope } from './shim.ts'

interface Posted {
  fetch?: number
  fetchAbort?: number
  request?: PluginRequest
}

/** A stand-in for the worker's global scope: an EventTarget that records what the shim posts. */
function fakeScope() {
  const posted: Posted[] = []
  const target = new EventTarget()
  const scope = Object.assign(target, {
    postMessage: (message: unknown) => {
      posted.push(message as Posted)
    }
  }) as unknown as ShimScope & EventTarget
  const deliver = (data: unknown) => scope.dispatchEvent(new MessageEvent('message', { data }))
  return { scope, posted, deliver }
}

const text = (value: string) => new TextEncoder().encode(value).buffer as ArrayBuffer

const reply = (id: number, overrides: Partial<PluginResponse> = {}) => ({
  fetchReply: id,
  ok: true,
  response: {
    status: 200,
    statusText: 'OK',
    url: 'https://a.example.org/x',
    headers: [] as Array<[string, string]>,
    body: text(''),
    ...overrides
  }
})

/** Lets the shim's async request-building finish so that the request has been posted. */
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

test('fetch posts the request and resolves with a real Response', async () => {
  const { scope, posted, deliver } = fakeScope()
  installFetchShim(scope)

  const pending = scope.fetch('https://a.example.org/x', {
    method: 'POST',
    body: 'q=1',
    headers: { 'Content-Type': 'text/plain', 'X-Plugin-Referer': 'https://a.example.org/' }
  })
  await tick()

  assert.equal(posted.length, 1)
  const [message] = posted
  assert.equal(message.fetch, 1)
  assert.equal(message.request?.url, 'https://a.example.org/x')
  assert.equal(message.request?.method, 'POST')
  assert.deepEqual(
    message.request?.headers.find(([name]) => name === 'x-plugin-referer'),
    ['x-plugin-referer', 'https://a.example.org/']
  )
  assert.equal(new TextDecoder().decode(message.request?.body), 'q=1')

  deliver(
    reply(1, {
      status: 201,
      statusText: 'Created',
      url: 'https://a.example.org/final',
      headers: [['x-a', 'b']],
      body: text('done')
    })
  )
  const res = await pending
  assert.ok(res instanceof Response)
  assert.equal(res.status, 201)
  assert.equal(await res.text(), 'done')
  assert.equal(res.headers.get('x-a'), 'b')
  assert.equal(res.url, 'https://a.example.org/final')
})

test('a GET carries no body', async () => {
  const { scope, posted, deliver } = fakeScope()
  installFetchShim(scope)
  const pending = scope.fetch('https://a.example.org/x')
  await tick()
  assert.equal(posted[0].request?.method, 'GET')
  assert.equal(posted[0].request?.body, undefined)
  deliver(reply(1))
  await pending
})

test('accepts a Request object and URL objects as input', async () => {
  const { scope, posted, deliver } = fakeScope()
  installFetchShim(scope)

  const first = scope.fetch(new URL('https://a.example.org/one'))
  const second = scope.fetch(new Request('https://a.example.org/two', { method: 'POST', body: 'hi' }))
  await tick()

  assert.equal(posted[0].request?.url, 'https://a.example.org/one')
  assert.equal(posted[1].request?.url, 'https://a.example.org/two')
  assert.equal(posted[1].request?.method, 'POST')
  assert.equal(new TextDecoder().decode(posted[1].request?.body), 'hi')
  deliver(reply(1))
  deliver(reply(2))
  await Promise.all([first, second])
})

test('a failed reply rejects with a TypeError', async () => {
  const { scope, deliver } = fakeScope()
  installFetchShim(scope)
  const pending = scope.fetch('https://a.example.org/x')
  await tick()
  deliver({ fetchReply: 1, ok: false, error: 'The host is not allowed.' })
  await assert.rejects(pending, (error: Error) => error instanceof TypeError && /not allowed/.test(error.message))
})

test('a status a Response cannot have rejects with a TypeError', async () => {
  const { scope, deliver } = fakeScope()
  installFetchShim(scope)
  const pending = scope.fetch('https://a.example.org/x')
  await tick()
  deliver(reply(1, { status: 0 }))
  await assert.rejects(pending, TypeError)
})

test('HEAD and body-less statuses resolve without a body', async () => {
  const { scope, deliver } = fakeScope()
  installFetchShim(scope)

  const noContent = scope.fetch('https://a.example.org/a')
  const head = scope.fetch('https://a.example.org/b', { method: 'HEAD' })
  await tick()
  deliver(reply(1, { status: 204, body: text('') }))
  deliver(reply(2, { status: 200, headers: [['content-length', '4']], body: text('') }))

  assert.equal((await noContent).status, 204)
  const res = await head
  assert.equal(res.status, 200)
  assert.equal(await res.text(), '')
})

test('aborting posts fetchAbort and rejects with the signal reason', async () => {
  const { scope, posted, deliver } = fakeScope()
  installFetchShim(scope)
  const controller = new AbortController()
  const pending = scope.fetch('https://a.example.org/x', { signal: controller.signal })
  await tick()

  const reason = new Error('gave up')
  controller.abort(reason)
  await assert.rejects(pending, (error: unknown) => error === reason)
  assert.deepEqual(posted.at(-1), { fetchAbort: 1 })

  // A late reply for the aborted call is swallowed without error.
  deliver(reply(1))
})

test('a signal that is already aborted rejects without posting anything', async () => {
  const { scope, posted } = fakeScope()
  installFetchShim(scope)
  await assert.rejects(scope.fetch('https://a.example.org/x', { signal: AbortSignal.abort() }), {
    name: 'AbortError'
  })
  assert.equal(posted.length, 0)
})

test('concurrent fetches resolve with their own replies, in any order', async () => {
  const { scope, deliver } = fakeScope()
  installFetchShim(scope)
  const one = scope.fetch('https://a.example.org/1')
  const two = scope.fetch('https://a.example.org/2')
  const three = scope.fetch('https://a.example.org/3')
  await tick()

  deliver(reply(3, { body: text('three') }))
  deliver(reply(1, { body: text('one') }))
  deliver(reply(2, { body: text('two') }))

  assert.deepEqual(await Promise.all([one, two, three].map(async p => (await p).text())), ['one', 'two', 'three'])
})

test('replies never reach later message listeners; other messages do', async () => {
  const { scope, deliver } = fakeScope()
  installFetchShim(scope)
  const seen: unknown[] = []
  scope.addEventListener('message', event => seen.push(event.data))

  const pending = scope.fetch('https://a.example.org/x')
  await tick()
  deliver(reply(1))
  await pending
  deliver({ id: 7, method: 'search' })

  assert.deepEqual(seen, [{ id: 7, method: 'search' }])
})

test('works when rebuilt from its source text', async () => {
  const { scope, posted, deliver } = fakeScope()
  new Function('scope', `(${installFetchShim.toString()})(scope)`)(scope)

  const pending = scope.fetch('https://a.example.org/x')
  await tick()
  assert.equal(posted[0].fetch, 1)
  deliver(reply(1, { body: text('round trip') }))
  assert.equal(await (await pending).text(), 'round trip')
})
