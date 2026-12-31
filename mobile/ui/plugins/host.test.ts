import assert from 'node:assert/strict'
import { afterEach, mock, test } from 'node:test'
import { PluginError, type PluginManifest } from '../../../src/core/plugin-host/manifest.ts'
import { PhonePluginHost, PhonePlugins, type PluginFrameLike, workerSource } from './host.ts'
import type { PluginFetch, PluginRequest, PluginResponse } from './proxy.ts'

const MANIFEST = { id: 'jamendo', name: 'Jamendo', hosts: ['api.example.org'], session: false } as PluginManifest
const CODE = 'export default { search: async () => [] }'
const SHA = 'abcdef0123456789'
const KEY = 'jamendo-abcdef012345'

afterEach(() => mock.timers.reset())

/** Lets promise callbacks run; the timers are mocked in some tests, so this waits on setImmediate, which is not. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

function fakeFrame() {
  const starts: { key: string; source: string }[] = []
  const posts: { key: string; message: unknown }[] = []
  const stops: string[] = []
  const frame: PluginFrameLike = {
    start: (key, source) => void starts.push({ key, source }),
    post: (key, message) => void posts.push({ key, message }),
    stop: key => void stops.push(key)
  }
  return { frame, starts, posts, stops }
}

const response = (overrides: Partial<PluginResponse> = {}): PluginResponse => ({
  status: 200,
  statusText: 'OK',
  url: 'https://api.example.org/',
  headers: [],
  body: new ArrayBuffer(0),
  ...overrides
})

const request = (url = 'https://api.example.org/'): PluginRequest => ({ url, method: 'GET', headers: [] })

function fakeProxy(answer: PluginFetch = async () => response()) {
  const seen: { request: unknown; signal: AbortSignal }[] = []
  const fetch: PluginFetch = (req, signal) => {
    seen.push({ request: req, signal })
    return answer(req, signal)
  }
  return { fetch, seen }
}

function setup(proxy = fakeProxy()) {
  const frame = fakeFrame()
  const host = new PhonePluginHost(MANIFEST, CODE, SHA, { frame: async () => frame.frame, fetch: proxy.fetch })
  const load = async () => {
    await settle()
    host.receive({ id: 0, ok: true })
    await settle()
  }
  return { host, ...frame, proxy, load }
}

test('workerSource installs the fetch shim, then the runner on the code as a blob module', () => {
  const source = workerSource('export default 1 // </script>')
  assert.ok(source.startsWith('(function installFetchShim('), 'the shim comes first')
  assert.ok(source.includes(')(self)'))
  assert.ok(
    source.includes(
      `const __pluginCode = URL.createObjectURL(new Blob([${JSON.stringify('export default 1 // </script>')}], { type: 'text/javascript' }))`
    )
  )
  assert.ok(source.includes('await import(__pluginCode)'))
  assert.ok(source.indexOf('installFetchShim') < source.indexOf('__pluginCode'))
})

test('starts the worker on the first call and answers it', async () => {
  const { host, starts, posts, load } = setup()
  assert.equal(host.key, KEY)

  const first = host.call('search', { query: 'x' })
  await settle()
  assert.deepEqual(starts, [{ key: KEY, source: workerSource(CODE) }])
  assert.deepEqual(posts, [], 'nothing is sent before the worker has loaded')
  await load()
  assert.deepEqual(posts, [{ key: KEY, message: { id: 1, method: 'search', args: { query: 'x' } } }])
  host.receive({ id: 1, ok: true, value: [{ title: 'A' }] })
  assert.deepEqual(await first, [{ title: 'A' }])

  const second = host.call('browse', {})
  await settle()
  assert.equal(starts.length, 1, 'the worker is started once')
  assert.deepEqual(posts[1], { key: KEY, message: { id: 2, method: 'browse', args: {} } })
  host.receive({ id: 2, ok: true, value: 'second' })
  assert.equal(await second, 'second')
})

test('a plugin error is a PluginError of at most 300 characters, prefixed with its name', async () => {
  const { host, load } = setup()

  const short = host.call('search', {})
  await load()
  const shortOutcome = assert.rejects(
    short,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo: boom'
  )
  host.receive({ id: 1, ok: false, error: 'boom' })
  await shortOutcome

  const long = host.call('search', {})
  await settle()
  const longOutcome = assert.rejects(long, (error: Error) => {
    assert.ok(error instanceof PluginError)
    assert.ok(error.message.startsWith('Jamendo: xxx'))
    assert.ok(error.message.length <= 300)
    return true
  })
  host.receive({ id: 2, ok: false, error: 'x'.repeat(5000) })
  await longOutcome
})

test('a reply over 1,000,000 characters is refused', async () => {
  const { host, load } = setup()
  const call = host.call('search', {})
  await load()
  const outcome = assert.rejects(
    call,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo: The plugin returned too much data.'
  )
  host.receive({ id: 1, ok: true, value: 'x'.repeat(1_000_000) })
  await outcome
})

test('replies for ids that were never asked are ignored', async () => {
  const { host, load } = setup()
  const call = host.call('search', {})
  await load()

  host.receive({ id: 99, ok: true, value: 'stray' })
  host.receive({ id: 1.5, ok: true, value: 'stray' })
  host.receive({ id: 1, value: 'no ok flag' })
  host.receive('nonsense')
  host.receive(null)
  host.receive({ id: 1, ok: true, value: 'real' })
  host.receive({ id: 1, ok: false, error: 'a second answer to the same call' })

  assert.equal(await call, 'real')
})

test('a fetch from the worker goes through the proxy and back', async () => {
  const proxy = fakeProxy(async req => {
    if ((req as PluginRequest).url.endsWith('/bad'))
      throw new PluginError(`Jamendo isn’t allowed to contact ${'a'.repeat(1000)}.`)
    return response({ status: 201 })
  })
  const { host, posts, load } = setup(proxy)
  const call = host.call('search', {})
  await load()
  posts.length = 0

  host.receive({ fetch: 7, request: request() })
  await settle()
  assert.deepEqual(proxy.seen[0].request, request())
  assert.deepEqual(posts, [{ key: KEY, message: { fetchReply: 7, ok: true, response: response({ status: 201 }) } }])

  host.receive({ fetch: 8, request: request('https://api.example.org/bad') })
  await settle()
  const failure = posts[1].message as unknown as { fetchReply: number; ok: boolean; error: string }
  assert.equal(failure.fetchReply, 8)
  assert.equal(failure.ok, false)
  assert.ok(failure.error.startsWith('Jamendo isn’t allowed to contact aaa'))
  assert.ok(failure.error.length <= 300)

  host.receive({ id: 1, ok: true, value: 1 })
  await call
})

test('a request the proxy fails without a message of its own is a generic failure', async () => {
  const proxy = fakeProxy(async () => {
    throw new Error('connect ECONNREFUSED 10.0.0.1:443')
  })
  const { host, posts, load } = setup(proxy)
  const call = host.call('search', {})
  await load()
  posts.length = 0

  host.receive({ fetch: 1, request: request() })
  await settle()
  assert.deepEqual(posts[0].message, {
    fetchReply: 1,
    ok: false,
    error: 'Jamendo couldn’t complete a request.'
  })
  host.receive({ id: 1, ok: true })
  await call
})

test('an aborted fetch aborts the proxy request and gets no reply', async () => {
  const proxy = fakeProxy(
    (_req, signal) =>
      new Promise<PluginResponse>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  )
  const { host, posts, load } = setup(proxy)
  const call = host.call('search', {})
  await load()
  posts.length = 0

  host.receive({ fetch: 7, request: request() })
  await settle()
  assert.equal(proxy.seen[0].signal.aborted, false)
  host.receive({ fetchAbort: 7 })
  await settle()

  assert.equal(proxy.seen[0].signal.aborted, true)
  assert.deepEqual(posts, [])
  host.receive({ fetchAbort: 123 }) // unknown id: nothing happens
  host.receive({ id: 1, ok: true })
  await call
})

test('a call that doesn’t answer in time, from a worker that doesn’t answer a ping either, stops it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const proxy = fakeProxy(() => new Promise<PluginResponse>(() => {}))
  const { host, starts, posts, stops, load } = setup(proxy)
  const call = host.call('search', {})
  await load()
  host.receive({ fetch: 3, request: request() })
  await settle()
  assert.equal(proxy.seen[0].signal.aborted, false)

  const outcome = assert.rejects(
    call,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo took too long to answer.'
  )
  mock.timers.tick(20_000)
  await outcome
  await settle()
  assert.deepEqual(stops, [], 'not stopped before the ping')
  assert.deepEqual(posts.at(-1), { key: KEY, message: { id: 2, method: 'ping', args: undefined } })

  mock.timers.tick(3000)
  await settle()
  assert.deepEqual(stops, [KEY])
  assert.equal(proxy.seen[0].signal.aborted, true)

  const next = host.call('search', {})
  await settle()
  assert.equal(starts.length, 2, 'the next call starts a new worker')
  host.receive({ id: 0, ok: true })
  await settle()
  host.receive({ id: 3, ok: true, value: 'fresh' })
  assert.equal(await next, 'fresh')
})

test('a slow call fails on its own, and a worker that still answers keeps running', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const { host, starts, posts, stops, load } = setup()
  const call = host.call('search', {})
  await load()
  const outcome = assert.rejects(call, /took too long/)
  mock.timers.tick(20_000)
  await outcome
  await settle()
  host.receive({ id: 2, ok: true, value: true })
  mock.timers.tick(3000)
  await settle()
  assert.deepEqual(stops, [])

  const next = host.call('search', {})
  await settle()
  assert.equal(starts.length, 1, 'the same worker answers the next call')
  assert.deepEqual(posts.at(-1), { key: KEY, message: { id: 3, method: 'search', args: {} } })
  host.receive({ id: 3, ok: true, value: 'warm' })
  assert.equal(await next, 'warm')
})

test('warm starts the worker ahead of the first call', async () => {
  const { host, starts, load } = setup()
  const warming = host.warm()
  await load()
  await warming
  assert.equal(starts.length, 1)
  host.dispose()
  await host.warm()
  assert.equal(starts.length, 1, 'a disposed host stays stopped')
})

test('a worker that does not start in 15 s fails the call', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const { host, starts, stops } = setup()
  const call = host.call('search', {})
  await settle()
  assert.equal(starts.length, 1)

  const outcome = assert.rejects(
    call,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo failed to start.'
  )
  mock.timers.tick(15_000)
  await outcome
  assert.deepEqual(stops, [KEY])
})

test('a load error fails the call and stops the worker', async () => {
  const { host, starts, stops } = setup()
  const call = host.call('search', {})
  await settle()

  const outcome = assert.rejects(
    call,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo: boom'
  )
  host.receive({ id: 0, ok: false, error: 'boom' })
  host.receive({ id: 0, ok: false, error: 'boom again' }) // the runner may report it a second time
  await outcome
  assert.deepEqual(stops, [KEY])

  const next = host.call('search', {})
  await settle()
  assert.equal(starts.length, 2, 'the next call starts fresh')
  host.receive({ id: 0, ok: true })
  await settle()
  host.receive({ id: 1, ok: true, value: 'ok' })
  assert.equal(await next, 'ok')
})

test('a load error longer than 300 characters is cut', async () => {
  const { host } = setup()
  const call = host.call('search', {})
  await settle()
  const outcome = assert.rejects(call, (error: Error) => error.message.length <= 300)
  host.receive({ id: 0, ok: false, error: 'y'.repeat(5000) })
  await outcome
})

test('disposing while the worker is still loading fails the call', async () => {
  const { host, stops } = setup()
  const call = host.call('search', {})
  await settle()
  const outcome = assert.rejects(call, (error: Error) => error.message === 'Jamendo stopped.')
  host.dispose()
  await outcome
  assert.deepEqual(stops, [KEY])
})

test('a call on a disposed host fails at once and starts no worker', async () => {
  const { host, starts, stops } = setup()
  host.dispose()

  await assert.rejects(
    host.call('search', {}),
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo stopped.'
  )
  await settle()
  assert.deepEqual(starts, [])
  assert.deepEqual(stops, [])
})

test('a call whose signal is aborted rejects with the signal’s reason', async () => {
  const { host } = setup()
  const controller = new AbortController()
  const call = host.call('search', {}, controller.signal)
  await settle()
  host.receive({ id: 0, ok: true })
  await settle()
  controller.abort(new Error('cancelled'))
  await assert.rejects(call, /cancelled/)
})

function phone(extra: { fetch?: typeof fetch } = {}) {
  const frame = fakeFrame()
  let opened = 0
  let onMessage: (key: string, message: unknown) => void = () => {}
  const plugins = new PhonePlugins({
    openFrame: async handler => {
      opened++
      onMessage = handler
      return frame.frame
    },
    fetch: extra.fetch ?? (async () => new Response('ok')),
    userAgent: 'WebView/1.0'
  })
  return {
    plugins,
    ...frame,
    opened: () => opened,
    fromWorker: (key: string, message: unknown) => onMessage(key, message)
  }
}

async function started(p: ReturnType<typeof phone>, manifest: PluginManifest, code: string, sha: string) {
  const call = p.plugins.runtime(manifest, code, sha).call('search', {})
  await settle()
  p.fromWorker(`${manifest.id}-${sha.slice(0, 12)}`, { id: 0, ok: true })
  await settle()
  return { call }
}

test('the frame is opened once, on the first start', async () => {
  const p = phone()
  const jamendo = p.plugins.runtime(MANIFEST, CODE, SHA)
  const other = p.plugins.runtime({ ...MANIFEST, id: 'other', name: 'Other' }, CODE, SHA)
  assert.equal(p.opened(), 0, 'nothing is opened until a plugin is called')

  const first = jamendo.call('search', {})
  const second = other.call('search', {})
  await settle()
  assert.equal(p.opened(), 1)
  assert.deepEqual(
    p.starts.map(start => start.key),
    [KEY, 'other-abcdef012345']
  )
  p.fromWorker(KEY, { id: 0, ok: true })
  p.fromWorker('other-abcdef012345', { id: 0, ok: true })
  await settle()
  p.fromWorker(KEY, { id: 1, ok: true, value: 'a' })
  p.fromWorker('other-abcdef012345', { id: 1, ok: true, value: 'b' })
  p.fromWorker('nobody-000000000000', { id: 1, ok: true, value: 'dropped' })
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b'])
})

test('a frame that fails to open fails the call, and the next call tries again', async () => {
  let attempts = 0
  const frame = fakeFrame()
  const plugins = new PhonePlugins({
    openFrame: async () => {
      if (++attempts === 1) throw new Error('no document')
      return frame.frame
    },
    fetch: async () => new Response('ok'),
    userAgent: 'WebView/1.0'
  })
  const runtime = plugins.runtime(MANIFEST, CODE, SHA)

  await assert.rejects(runtime.call('search', {}), (error: Error) => error.message === 'Jamendo failed to start.')
  const again = runtime.call('search', {})
  await settle()
  assert.equal(frame.starts.length, 1)
  assert.equal(attempts, 2)
  plugins.retain(new Set())
  await assert.rejects(again, /Jamendo stopped\./)
})

test('the same code reuses the runtime', () => {
  const p = phone()
  assert.equal(p.plugins.runtime(MANIFEST, CODE, SHA), p.plugins.runtime(MANIFEST, CODE, SHA))
})

test('new code replaces the runtime and fails the old one’s pending calls', async () => {
  const p = phone()
  const { call: pending } = await started(p, MANIFEST, CODE, SHA)
  const outcome = assert.rejects(
    pending,
    (error: Error) => error instanceof PluginError && error.message === 'Jamendo stopped.'
  )

  const newer = p.plugins.runtime(MANIFEST, 'export default {}', '1234567890abcdef')
  await outcome
  assert.deepEqual(p.stops, [KEY])

  const call = newer.call('search', {})
  await settle()
  assert.equal(p.starts.at(-1)?.key, 'jamendo-1234567890ab')
  p.fromWorker('jamendo-1234567890ab', { id: 0, ok: true })
  await settle()
  p.fromWorker('jamendo-1234567890ab', { id: 1, ok: true, value: 'new' })
  assert.equal(await call, 'new')
})

test('retain stops plugins that were removed', async () => {
  const p = phone()
  const other = { ...MANIFEST, id: 'other', name: 'Other' }
  const { call: kept } = await started(p, MANIFEST, CODE, SHA)
  const { call: dropped } = await started(p, other, CODE, SHA)
  const outcome = assert.rejects(dropped, (error: Error) => error.message === 'Other stopped.')

  const before = p.plugins.runtime(other, CODE, SHA)
  p.plugins.retain(new Set(['plugin-jamendo']))
  await outcome
  assert.deepEqual(p.stops, ['other-abcdef012345'])

  p.fromWorker(KEY, { id: 1, ok: true, value: 'still here' })
  assert.equal(await kept, 'still here')

  // A removed plugin that comes back is a fresh runtime, not the stopped one.
  assert.notEqual(p.plugins.runtime(other, CODE, SHA), before)
})

test('only session plugins keep cookies', async () => {
  const login = (): Response => {
    return new Response('ok', { headers: { 'Set-Cookie': 'sid=1; Path=/' } })
  }
  const sent: Headers[] = []
  const native = (async (_url: string, init: RequestInit) => {
    sent.push(new Headers(init.headers))
    return sent.length % 2 === 1 ? login() : new Response('ok')
  }) as unknown as typeof fetch

  for (const session of [true, false]) {
    sent.length = 0
    const p = phone({ fetch: native })
    const manifest = { ...MANIFEST, session }
    const { call } = await started(p, manifest, CODE, SHA)
    for (const n of [1, 2]) {
      p.fromWorker(KEY, { fetch: n, request: request(`https://api.example.org/${n}`) })
      await settle()
    }
    assert.equal(sent.length, 2)
    assert.equal(sent[0].get('cookie'), null)
    assert.equal(
      sent[1].get('cookie'),
      session ? 'sid=1' : null,
      session ? 'the jar sends it back' : 'no jar, no cookie'
    )
    p.fromWorker(KEY, { id: 1, ok: true })
    await call
  }
})

test('an aborted call tells the worker, so it stops the call’s downloads', async () => {
  const { host, posts, load } = setup()
  const controller = new AbortController()
  const call = host.call('search', { query: 'x' }, controller.signal)
  await load()
  controller.abort()
  await assert.rejects(call)
  assert.deepEqual(posts.at(-1), { key: KEY, message: { id: 1, cancel: true } })
})
