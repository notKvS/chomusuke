// The only way a phone plugin reaches the network. A plugin's worker has no network of its own: every request it
// makes arrives at the main page as a plain message, and this decides whether to send it. The message is
// untrusted: a plugin can post any object, not only what a well-behaved shim would build, so the shape is checked
// here and the policy matches the desktop's (src/main/plugin-host/host.ts configureSession): https to declared
// hosts on the default port only, the page's own Origin/Referer never sent, X-Plugin-* swapped in, cookies only
// through the jar of a session plugin.

import { logger } from '../../../src/core/log.ts'
import type { CookieJar } from '../../../src/core/plugin-host/cookie-jar.ts'
import { applyPluginHeaders } from '../../../src/core/plugin-host/headers.ts'
import { hostAllowed, PluginError, type PluginManifest } from '../../../src/core/plugin-host/manifest.ts'

export interface PluginRequest {
  url: string
  method: string
  headers: Array<[string, string]>
  body?: ArrayBuffer
}

export interface PluginResponse {
  status: number
  statusText: string
  /** The URL the answer came from, after redirects. */
  url: string
  headers: Array<[string, string]>
  body: ArrayBuffer
}

export interface ProxyDeps {
  /** The native HTTP client (Tauri's), which hands back redirects instead of following them. */
  fetch: typeof fetch
  /** Sent when the plugin asks for none: the web view's own. */
  userAgent: string
  /** Cookies for a plugin that signs in; null for the rest, which keep none. */
  jar: CookieJar | null
  /** How long one request may take before it is cut off; tests shorten it. */
  timeoutMs?: number
}

export type PluginFetch = (request: unknown, signal: AbortSignal) => Promise<PluginResponse>

const log = logger('plugins')

const MAX_REDIRECTS = 5
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024
const MAX_REQUEST_BYTES = 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000
const MAX_HEADERS = 100
const METHODS = new Set(['GET', 'HEAD', 'POST'])
const REDIRECTS = new Set([301, 302, 303, 307, 308])

// What the fetch spec says a page may not set (the browser decides them), plus User-Agent, which a plugin asks for
// as X-Plugin-User-Agent. Without the web view's checks in the way, the proxy has to enforce this itself.
const FORBIDDEN = new Set([
  'accept-charset',
  'accept-encoding',
  'connection',
  'content-length',
  'cookie',
  'date',
  'dnt',
  'expect',
  'host',
  'keep-alive',
  'origin',
  'referer',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'via'
])
const FORBIDDEN_PREFIXES = ['access-control-request-', 'proxy-', 'sec-']
// Describe the body, so they go when a redirect turns a POST into a GET.
const BODY_HEADERS = new Set(['content-encoding', 'content-language', 'content-location', 'content-type'])

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]{0,8192}$/

interface Checked {
  method: string
  headers: Record<string, string>
  body?: ArrayBuffer
}

/** Builds the proxy for one plugin; every refusal rejects with a PluginError whose message is safe to show. */
export function createPluginFetch(manifest: PluginManifest, deps: ProxyDeps): PluginFetch {
  const refuse = (what: string) => new PluginError(`${manifest.name} ${what}`)

  /** The URL if a plugin may contact it: https, default port, no user info, a declared host, never localhost. */
  function checkUrl(value: string | URL, base?: URL): URL {
    let url: URL
    try {
      url = new URL(value, base)
    } catch {
      throw refuse('asked for an invalid address.')
    }
    const host = url.hostname.replace(/\.$/, '')
    const allowed =
      url.protocol === 'https:' &&
      url.port === '' &&
      url.username === '' &&
      url.password === '' &&
      host !== 'localhost' &&
      !host.endsWith('.localhost') &&
      hostAllowed(host, manifest.hosts)
    if (!allowed) throw refuse(`isn’t allowed to contact ${host || 'that address'}.`)
    return url
  }

  /** Checks the shape of whatever the plugin posted; headers come back keyed by lower-case name, repeats joined. */
  function parse(raw: unknown): { url: URL } & Checked {
    const shape = () => refuse('sent a malformed request.')
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw shape()
    const { url, method, headers, body } = raw as Record<string, unknown>
    if (typeof url !== 'string' || typeof method !== 'string' || !Array.isArray(headers)) throw shape()
    if (headers.length > MAX_HEADERS) throw shape()

    const verb = method.toUpperCase()
    if (!METHODS.has(verb)) throw refuse(`can’t send ${method.slice(0, 20)} requests.`)

    if (body !== undefined && !(body instanceof ArrayBuffer)) throw shape()
    if (body && body.byteLength > MAX_REQUEST_BYTES) throw refuse('tried to send too much data.')
    if (body && body.byteLength > 0 && verb !== 'POST') throw shape()

    const folded: Record<string, string> = {}
    for (const pair of headers) {
      if (!Array.isArray(pair) || pair.length !== 2) throw shape()
      const [name, value] = pair
      if (typeof name !== 'string' || typeof value !== 'string') throw shape()
      if (!HEADER_NAME.test(name) || !HEADER_VALUE.test(value)) throw shape()
      const lower = name.toLowerCase()
      if (FORBIDDEN.has(lower) || FORBIDDEN_PREFIXES.some(prefix => lower.startsWith(prefix))) continue
      folded[lower] = lower in folded ? `${folded[lower]}, ${value}` : value
    }
    return { url: checkUrl(url), method: verb, headers: folded, ...(body?.byteLength ? { body } : {}) }
  }

  /** The headers for one hop: ours out, the plugin's X-Plugin-* in, the jar's cookies for that host. */
  function headersFor(url: URL, wanted: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [name, value] of Object.entries(applyPluginHeaders(wanted))) out[name.toLowerCase()] = value
    // An empty Origin is how the native client is told to leave it out (it would otherwise send none or ours).
    out.origin ??= ''
    out['user-agent'] ??= deps.userAgent
    const cookie = deps.jar?.header(url.hostname.replace(/\.$/, ''))
    if (cookie) out.cookie = cookie
    return out
  }

  async function readBody(res: Response): Promise<ArrayBuffer> {
    const reader = res.body?.getReader()
    if (!reader) return new ArrayBuffer(0)
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        throw refuse('received too much data.')
      }
      chunks.push(value)
    }
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      body.set(chunk, offset)
      offset += chunk.byteLength
    }
    return body.buffer
  }

  async function send(raw: unknown, signal: AbortSignal, timeout: AbortSignal): Promise<PluginResponse> {
    signal.throwIfAborted()
    const first = parse(raw)
    // Dropped for good once a redirect leaves the origin it was meant for.
    const wanted = { ...first.headers }
    let { url, method, body } = first
    const abort = AbortSignal.any([signal, timeout])

    for (let redirects = 0; ; redirects++) {
      // Hand redirects back for vetting: `redirect: 'manual'` for any client, and the native option stated outright
      // so this doesn't depend on how the platform's fetch wrapper maps one to the other.
      const init: RequestInit & { maxRedirections: number } = {
        method,
        headers: headersFor(url, wanted),
        redirect: 'manual',
        maxRedirections: 0,
        signal: abort,
        ...(body ? { body } : {})
      }
      const res = await deps.fetch(url.toString(), init)

      // A client that followed a redirect anyway would have skipped the host checks on the hops it took.
      if (res.url && withoutHash(res.url) !== withoutHash(url.toString())) {
        await res.body?.cancel().catch(() => {})
        throw refuse('was redirected without being asked.')
      }

      if (deps.jar) {
        const host = url.hostname.replace(/\.$/, '')
        for (const cookie of res.headers.getSetCookie()) deps.jar.store(host, cookie)
      }

      const location = REDIRECTS.has(res.status) ? res.headers.get('location') : null
      if (location === null) {
        return {
          status: res.status,
          statusText: res.statusText,
          url: url.toString(),
          // Cookies belong to the jar, never to the plugin.
          headers: [...res.headers].filter(([name]) => name.toLowerCase() !== 'set-cookie'),
          body: await readBody(res)
        }
      }

      await res.body?.cancel().catch(() => {})
      if (redirects >= MAX_REDIRECTS) throw refuse('was redirected too many times.')
      const next = checkUrl(location, url)
      if (next.origin !== url.origin) delete wanted.authorization
      // Like the fetch spec: 303, or 301/302 after a POST, turns into a GET without the body.
      if (res.status === 303 ? method !== 'HEAD' : (res.status === 301 || res.status === 302) && method === 'POST') {
        method = 'GET'
        body = undefined
        for (const name of Object.keys(wanted)) if (BODY_HEADERS.has(name)) delete wanted[name]
      }
      url = next
    }
  }

  return async (raw, signal) => {
    const timeout = AbortSignal.timeout(deps.timeoutMs ?? REQUEST_TIMEOUT_MS)
    // As on desktop, every refused or failed request is logged with the plugin's id; the plugin only gets the message.
    const failed = (error: unknown) => {
      const { method, url } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
      const what = `${typeof method === 'string' ? method.slice(0, 20) : '?'} ${typeof url === 'string' ? url.slice(0, 500) : '?'}`
      log.warn(`${manifest.id}: network: ${what} → ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      return await send(raw, signal, timeout)
    } catch (error) {
      // Whoever asked to stop gets their own reason back (and nothing went wrong that is worth logging).
      if (signal.aborted && !(error instanceof PluginError)) throw signal.reason
      failed(error)
      if (error instanceof PluginError) throw error
      // The native client rejects an aborted request with its own error, so the timeout is told apart by its signal.
      if (timeout.aborted) throw refuse('took too long to answer.')
      // Native errors can carry addresses and internals; the plugin only learns that it failed.
      throw refuse('couldn’t complete a request.')
    }
  }
}

const withoutHash = (value: string) => {
  try {
    const url = new URL(value)
    url.hash = ''
    return url.toString()
  } catch {
    return value
  }
}
