import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installedPlatform, installPlatform, type Logger } from '../../../src/core/platform.ts'
import { CookieJar } from '../../../src/core/plugin-host/cookie-jar.ts'
import { PluginError, type PluginManifest } from '../../../src/core/plugin-host/manifest.ts'
import { createPluginFetch, type PluginRequest } from './proxy.ts'

const MANIFEST = {
  id: 'example',
  name: 'Example',
  hosts: ['api.example.org', '*.cdn.example.org']
} as PluginManifest

const USER_AGENT = 'WebView/1.0'
const MB = 1024 * 1024

type Reply = Response | ((init: RequestInit) => Promise<Response>)

/** A native fetch that records every call and answers from a script; it never touches the network. */
function fakeNative(...script: Reply[]) {
  const calls: { url: string; init: RequestInit }[] = []
  const fetch = (async (input: string, init: RequestInit) => {
    calls.push({ url: input, init })
    const reply = script.shift()
    if (!reply) throw new Error('the fake fetch ran out of replies')
    return typeof reply === 'function' ? reply(init) : reply
  }) as unknown as typeof globalThis.fetch
  return { calls, fetch }
}

const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } })
const ok = (body = 'ok', headers?: Record<string, string>) => new Response(body, { status: 200, headers })

const request = (url: string, extra: Partial<PluginRequest> = {}): PluginRequest => ({
  url,
  method: 'GET',
  headers: [],
  ...extra
})

const setup = (replies: Reply[], jar: CookieJar | null = null, hosts = MANIFEST.hosts, timeoutMs?: number) => {
  const native = fakeNative(...replies)
  const send = createPluginFetch(
    { ...MANIFEST, hosts },
    { fetch: native.fetch, userAgent: USER_AGENT, jar, ...(timeoutMs ? { timeoutMs } : {}) }
  )
  return { ...native, send, call: (req: unknown) => send(req, new AbortController().signal) }
}

const sentHeaders = (init: RequestInit) => new Headers(init.headers)
const text = (buffer: ArrayBuffer) => new TextDecoder().decode(buffer)
const bytes = (value: string) => new TextEncoder().encode(value).buffer as ArrayBuffer

test('sends a GET to a declared host through the native fetch', async () => {
  const { calls, call } = setup([ok()])

  const result = await call(request('https://api.example.org/search?q=a'))

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.example.org/search?q=a')
  assert.equal(calls[0].init.redirect, 'manual')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(result.status, 200)
  assert.equal(text(result.body), 'ok')
  assert.equal(result.url, 'https://api.example.org/search?q=a')
})

test('refuses undeclared hosts, http, odd ports, user info and localhost names', async () => {
  const { calls, call } = setup([], null, [...MANIFEST.hosts, 'ipc.localhost'])
  for (const url of [
    'https://evil.example.com/',
    'http://api.example.org/',
    'https://api.example.org:8443/',
    'https://u:p@api.example.org/',
    'https://localhost/',
    'https://ipc.localhost/',
    'https://ipc.localhost./',
    'file:///etc/passwd',
    'not a url'
  ]) {
    await assert.rejects(call(request(url)), PluginError, url)
  }
  assert.equal(calls.length, 0)
})

test('refuses methods other than GET, HEAD and POST, and bodies over 1 MB', async () => {
  const { calls, call } = setup([ok(), ok(), ok()])
  for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'CONNECT', 'TRACE', 'FOO']) {
    await assert.rejects(call(request('https://api.example.org/', { method })), PluginError, method)
  }
  await assert.rejects(
    call(request('https://api.example.org/', { method: 'POST', body: new ArrayBuffer(MB + 1) })),
    PluginError
  )
  await assert.rejects(
    call(request('https://api.example.org/', { method: 'GET', body: bytes('x') })),
    PluginError,
    'a GET carries no body'
  )
  assert.equal(calls.length, 0)

  await call(request('https://api.example.org/', { method: 'head' }))
  await call(request('https://api.example.org/', { method: 'POST', body: new ArrayBuffer(MB) }))
  assert.deepEqual(
    calls.map(c => c.init.method),
    ['HEAD', 'POST']
  )
})

test('a request posted without the shim is checked the same way', async () => {
  const { calls, call } = setup([ok()])
  const url = 'https://api.example.org/'
  for (const forged of [
    undefined,
    null,
    'https://api.example.org/',
    [],
    {},
    { method: 'GET', headers: [] },
    { url: 7, method: 'GET', headers: [] },
    { url, headers: [] },
    { url, method: 7, headers: [] },
    { url, method: 'GET' },
    { url, method: 'GET', headers: { Accept: '*/*' } },
    { url, method: 'GET', headers: [['Accept']] },
    { url, method: 'GET', headers: [['Accept', 'a', 'b']] },
    { url, method: 'GET', headers: [['Accept', 7]] },
    { url, method: 'GET', headers: ['Accept: */*'] },
    { url, method: 'GET', headers: [['bad name', 'x']] },
    { url, method: 'GET', headers: [['X-A', 'line\r\nInjected: 1']] },
    { url, method: 'GET', headers: Array.from({ length: 101 }, (_, i) => [`x-${i}`, 'v']) },
    { url, method: 'POST', headers: [], body: 'a string' },
    { url, method: 'POST', headers: [], body: new Uint8Array(4) },
    { url, method: 'POST', headers: [], body: { byteLength: 1 } }
  ]) {
    await assert.rejects(call(forged), PluginError, JSON.stringify(forged))
  }
  assert.equal(calls.length, 0)

  // The headers a plugin must not set are dropped rather than sent.
  await call(
    request(url, {
      headers: [
        ['Cookie', 'sid=stolen'],
        ['Host', 'evil.example.com'],
        ['Origin', 'https://evil.example.com'],
        ['Referer', 'https://evil.example.com/'],
        ['User-Agent', 'Mine/1'],
        ['Sec-Fetch-Mode', 'navigate'],
        ['Proxy-Authorization', 'Basic eDp5'],
        ['Content-Length', '999'],
        ['Accept', 'application/json']
      ]
    })
  )
  const sent = sentHeaders(calls[0].init)
  assert.equal(sent.get('cookie'), null)
  assert.equal(sent.get('host'), null)
  assert.equal(sent.get('origin'), '')
  assert.equal(sent.get('referer'), null)
  assert.equal(sent.get('user-agent'), USER_AGENT)
  assert.equal(sent.get('sec-fetch-mode'), null)
  assert.equal(sent.get('proxy-authorization'), null)
  assert.equal(sent.get('content-length'), null)
  assert.equal(sent.get('accept'), 'application/json')
})

test('maps X-Plugin headers and removes our Origin', async () => {
  const { calls, call } = setup([ok(), ok()])

  await call(request('https://api.example.org/', { headers: [['X-Plugin-User-Agent', 'A/1']] }))
  const first = sentHeaders(calls[0].init)
  assert.equal(first.get('user-agent'), 'A/1')
  assert.equal(first.get('origin'), '', 'an empty Origin asks the native client to leave it out')
  assert.ok(![...first.keys()].some(name => name.startsWith('x-plugin-')))

  await call(
    request('https://api.example.org/', {
      headers: [
        ['X-Plugin-Origin', 'https://api.example.org'],
        ['X-Plugin-Referer', 'https://api.example.org/home']
      ]
    })
  )
  const second = sentHeaders(calls[1].init)
  assert.equal(second.get('origin'), 'https://api.example.org')
  assert.equal(second.get('referer'), 'https://api.example.org/home')
})

test('sends the web view user agent when the plugin asks for none', async () => {
  const { calls, call } = setup([ok()])
  await call(request('https://api.example.org/'))
  assert.equal(sentHeaders(calls[0].init).get('user-agent'), USER_AGENT)
})

test('follows up to 5 redirects, checking every hop', async () => {
  const hop = setup([redirect(302, 'https://x.cdn.example.org/a'), ok('landed')])
  const landed = await hop.call(request('https://api.example.org/start'))
  assert.equal(hop.calls.length, 2)
  assert.equal(hop.calls[1].url, 'https://x.cdn.example.org/a')
  assert.equal(landed.url, 'https://x.cdn.example.org/a')
  assert.equal(text(landed.body), 'landed')

  const relative = setup([redirect(301, '/other'), ok()])
  await relative.call(request('https://api.example.org/start'))
  assert.equal(relative.calls[1].url, 'https://api.example.org/other')

  const evil = setup([redirect(302, 'https://evil.example.com/'), ok()])
  await assert.rejects(evil.call(request('https://api.example.org/')), PluginError)
  assert.equal(evil.calls.length, 1, 'the second hop is never fetched')

  const insecure = setup([redirect(302, 'http://api.example.org/'), ok()])
  await assert.rejects(insecure.call(request('https://api.example.org/')), PluginError)
  assert.equal(insecure.calls.length, 1)

  const five = setup([
    ...Array(5)
      .fill(0)
      .map((_, i) => redirect(302, `/r${i}`)),
    ok()
  ])
  assert.equal((await five.call(request('https://api.example.org/'))).status, 200)

  const six = setup([
    ...Array(6)
      .fill(0)
      .map((_, i) => redirect(302, `/r${i}`)),
    ok()
  ])
  await assert.rejects(six.call(request('https://api.example.org/')), /redirected too many times/)
  assert.equal(six.calls.length, 6)
})

test('redirects change the method like the fetch spec says', async () => {
  const post = (extra: Partial<PluginRequest> = {}) =>
    request('https://api.example.org/form', {
      method: 'POST',
      body: bytes('a=1'),
      headers: [['Content-Type', 'application/x-www-form-urlencoded']],
      ...extra
    })

  const see = setup([redirect(303, '/done'), ok()])
  await see.call(post())
  assert.equal(see.calls[1].init.method, 'GET')
  assert.equal(see.calls[1].init.body, undefined)
  assert.equal(sentHeaders(see.calls[1].init).get('content-type'), null)

  const found = setup([redirect(302, '/done'), ok()])
  await found.call(post())
  assert.equal(found.calls[1].init.method, 'GET')
  assert.equal(found.calls[1].init.body, undefined)

  const temporary = setup([redirect(307, '/again'), ok()])
  await temporary.call(post())
  assert.equal(temporary.calls[1].init.method, 'POST')
  assert.equal(text(temporary.calls[1].init.body as ArrayBuffer), 'a=1')
  assert.equal(sentHeaders(temporary.calls[1].init).get('content-type'), 'application/x-www-form-urlencoded')

  const head = setup([redirect(302, '/done'), ok()])
  await head.call(request('https://api.example.org/', { method: 'HEAD' }))
  assert.equal(head.calls[1].init.method, 'HEAD')
})

test('a hop to another origin drops Authorization', async () => {
  const headers: Array<[string, string]> = [['Authorization', 'Bearer secret']]

  const across = setup([redirect(302, 'https://x.cdn.example.org/a'), redirect(302, '/b'), ok()])
  await across.call(request('https://api.example.org/', { headers }))
  assert.equal(sentHeaders(across.calls[0].init).get('authorization'), 'Bearer secret')
  assert.equal(sentHeaders(across.calls[1].init).get('authorization'), null)
  assert.equal(sentHeaders(across.calls[2].init).get('authorization'), null, 'and it stays dropped')

  const same = setup([redirect(302, '/b'), ok()])
  await same.call(request('https://api.example.org/', { headers }))
  assert.equal(sentHeaders(same.calls[1].init).get('authorization'), 'Bearer secret')
})

test('cookies: none without a jar; the jar’s for session plugins', async () => {
  const cookie = () => ok('ok', { 'Set-Cookie': 'sid=1; Path=/', 'X-Other': 'kept' })

  const none = setup([cookie(), ok()])
  const first = await none.call(request('https://api.example.org/login'))
  await none.call(request('https://api.example.org/next'))
  assert.equal(sentHeaders(none.calls[1].init).get('cookie'), null)
  assert.ok(!first.headers.some(([name]) => name.toLowerCase() === 'set-cookie'))
  assert.deepEqual(
    first.headers.filter(([name]) => name.toLowerCase() === 'x-other'),
    [['x-other', 'kept']]
  )

  const jar = new CookieJar()
  const kept = setup([cookie(), ok()], jar)
  const login = await kept.call(request('https://api.example.org/login'))
  assert.equal(jar.header('api.example.org'), 'sid=1')
  assert.ok(!login.headers.some(([name]) => name.toLowerCase() === 'set-cookie'))
  assert.equal(sentHeaders(kept.calls[0].init).get('cookie'), null)
  await kept.call(request('https://api.example.org/next', { headers: [['Cookie', 'sid=plugin-made']] }))
  assert.equal(sentHeaders(kept.calls[1].init).get('cookie'), 'sid=1')

  const other = setup([ok()], jar)
  await other.call(request('https://x.cdn.example.org/'))
  assert.equal(sentHeaders(other.calls[0].init).get('cookie'), null, 'cookies stay with their host')
})

test('cookies set on a redirect hop are kept and sent to the next hop', async () => {
  const jar = new CookieJar()
  const { calls, call } = setup(
    [new Response(null, { status: 302, headers: { location: '/in', 'Set-Cookie': 'sid=2' } }), ok()],
    jar
  )
  await call(request('https://api.example.org/login'))
  assert.equal(sentHeaders(calls[1].init).get('cookie'), 'sid=2')
})

test('a response over 10 MB fails', async () => {
  const exact = setup([ok('x'.repeat(10 * MB))])
  assert.equal((await exact.call(request('https://api.example.org/'))).body.byteLength, 10 * MB)

  const over = setup([ok('x'.repeat(10 * MB + 1))])
  await assert.rejects(over.call(request('https://api.example.org/')), PluginError)
})

test('aborting the signal aborts the native request', async () => {
  let seen: AbortSignal | null | undefined
  const { send } = setup([
    init =>
      new Promise((_resolve, reject) => {
        seen = init.signal
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
  ])
  const controller = new AbortController()

  const pending = send(request('https://api.example.org/'), controller.signal)
  controller.abort(new Error('stopped'))

  await assert.rejects(pending, /stopped/)
  assert.ok(seen?.aborted)

  await assert.rejects(setup([ok()]).send(request('https://api.example.org/'), AbortSignal.abort()))
})

test('a failing native request fails with a message that is safe to show', async () => {
  const { call } = setup([
    async () => {
      throw new Error('tcp connect error at 10.0.0.5:443')
    }
  ])
  await assert.rejects(call(request('https://api.example.org/')), (error: Error) => {
    assert.ok(error instanceof PluginError)
    assert.ok(!error.message.includes('10.0.0.5'))
    return true
  })
})

test('the request asks the native client not to follow redirects, and a response from another URL is refused', async () => {
  const sent = setup([ok()])
  await sent.call(request('https://api.example.org/a'))
  assert.equal((sent.calls[0].init as { maxRedirections?: number }).maxRedirections, 0)

  // A client that followed a redirect itself answers 200 from a URL the hop didn't ask for.
  const followed = Object.defineProperty(ok('secret'), 'url', { value: 'https://evil.example.com/' })
  const refused = setup([followed])
  await assert.rejects(refused.call(request('https://api.example.org/a')), PluginError)

  // The same URL (even with a fragment on ours) is fine.
  const same = Object.defineProperty(ok(), 'url', { value: 'https://api.example.org/a' })
  assert.equal((await setup([same]).call(request('https://api.example.org/a#top'))).status, 200)
})

test('a request that outlasts the timeout says it took too long, even when the native client rejects with its own error', async () => {
  const { call } = setup(
    [
      init =>
        new Promise((_resolve, reject) => {
          // tauri-plugin-http rejects an aborted request with a plain Error, not the signal's reason.
          init.signal?.addEventListener('abort', () => reject(new Error('Request cancelled')))
        })
    ],
    null,
    MANIFEST.hosts,
    20
  )
  await assert.rejects(
    call(request('https://api.example.org/slow')),
    (error: Error) => error instanceof PluginError && error.message === 'Example took too long to answer.'
  )
})

/** Runs `body` with the platform's logger replaced by a recorder; every warning comes back as one line. */
async function withLog(body: () => Promise<void>): Promise<string[]> {
  const lines: string[] = []
  const previous = installedPlatform()
  const sink = (scope: string): Logger => {
    const write =
      (level: string) =>
      (...params: unknown[]) =>
        void lines.push(`${scope} ${level} ${params.join(' ')}`)
    return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') }
  }
  installPlatform({ files: {} as never, logger: sink })
  try {
    await body()
  } finally {
    if (previous) installPlatform(previous)
  }
  return lines
}

test('refused and failed requests are logged with the plugin id; the native detail stays in the log', async () => {
  const lines = await withLog(async () => {
    const { call } = setup([
      async () => {
        throw new Error('tcp connect error at 10.0.0.5:443')
      }
    ])
    await assert.rejects(call(request('https://evil.example.com/x')), PluginError)
    await assert.rejects(call(request('https://api.example.org/y')), (error: Error) => {
      assert.ok(!error.message.includes('10.0.0.5'))
      return true
    })
  })

  assert.equal(lines.length, 2)
  assert.match(
    lines[0],
    /^plugins warn example: network: GET https:\/\/evil\.example\.com\/x → Example isn.t allowed to contact evil\.example\.com/
  )
  assert.match(
    lines[1],
    /^plugins warn example: network: GET https:\/\/api\.example\.org\/y → tcp connect error at 10\.0\.0\.5:443$/
  )
})

test('a request the plugin itself aborted is not logged', async () => {
  const lines = await withLog(async () => {
    const { send } = setup([ok()])
    await assert.rejects(send(request('https://api.example.org/'), AbortSignal.abort()))
  })
  assert.deepEqual(lines, [])
})
