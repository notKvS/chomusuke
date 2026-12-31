// Runs phone plugins. Each plugin is a worker inside the sandboxed plugin frame (public/plugin-frame.js), which only
// relays messages; everything is decided here on the main page: timeouts, how big a reply may be, and which network
// requests go out (through the proxy). This mirrors the desktop's PluginHost (src/main/plugin-host/host.ts) and the
// checks of its plugin window (src/renderer/src/plugin-host.ts).

import { CookieJar } from '../../../src/core/plugin-host/cookie-jar.ts'
import { PluginError, type PluginManifest } from '../../../src/core/plugin-host/manifest.ts'
import type { PluginMethod, PluginRuntime } from '../../../src/core/plugin-host/provider.ts'
import { runnerSource } from '../../../src/core/plugin-host/runner.ts'
import { createPluginFetch, type PluginFetch } from './proxy.ts'
import { installFetchShim } from './shim.ts'

export interface PluginFrameLike {
  start(key: string, source: string): void
  post(key: string, message: unknown): void
  stop(key: string): void
}

const START_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 20_000
/** A worker that doesn't answer a ping this fast after a call timed out is stuck, not waiting on the network. */
const PING_TIMEOUT_MS = 3000
const MAX_REPLY_CHARS = 1_000_000
const MAX_ERROR = 300

/**
 * The module source of a plugin's worker: the fetch shim, then the plugin code as a blob module loaded by the same
 * runner the desktop uses. The frame starts it (it holds messages until the plugin module has loaded).
 */
export function workerSource(code: string): string {
  return [
    `(${installFetchShim.toString()})(self)`,
    `const __pluginCode = URL.createObjectURL(new Blob([${JSON.stringify(code)}], { type: 'text/javascript' }))`,
    runnerSource('__pluginCode')
  ].join('\n')
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

/**
 * Runs one plugin in a worker. Started on the first call (or warmed ahead of it). A call that doesn't answer in time
 * fails on its own; the worker is only stopped (so runaway code can't spin forever) when it doesn't answer a ping
 * either, and the next call starts it again.
 */
export class PhonePluginHost implements PluginRuntime {
  readonly key: string
  private readonly manifest: PluginManifest
  private readonly code: string
  private readonly deps: { frame: () => Promise<PluginFrameLike>; fetch: PluginFetch }
  private frame: PluginFrameLike | null = null
  private disposed = false
  private started: Promise<void> | null = null
  /** Identifies one start, so a frame that opens or a timer that fires after a dispose does nothing. */
  private run: object | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null
  private onLoaded: { resolve: () => void; reject: (error: Error) => void } | null = null
  /** Never reset, so a late reply from a stopped worker can't be taken for an answer to a newer call. */
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly fetches = new Map<number, AbortController>()
  /** Set while a ping checks whether the worker is stuck. */
  private checking = false

  constructor(
    manifest: PluginManifest,
    code: string,
    codeSha256: string,
    deps: { frame: () => Promise<PluginFrameLike>; fetch: PluginFetch }
  ) {
    this.manifest = manifest
    this.code = code
    this.deps = deps
    this.key = `${manifest.id}-${codeSha256.slice(0, 12)}`
  }

  call(method: PluginMethod, args: unknown, signal?: AbortSignal): Promise<unknown> {
    return this.request(method, args, CALL_TIMEOUT_MS, signal)
  }

  async warm(): Promise<void> {
    if (this.disposed) return
    await this.start()
  }

  private async request(
    method: PluginMethod | 'ping',
    args: unknown,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<unknown> {
    // A worker started now would sit under a key nothing routes to, and its start timeout could stop a newer host's.
    if (this.disposed) throw new PluginError(`${this.manifest.name} stopped.`)
    await this.start()
    const frame = this.frame
    if (!frame) throw new PluginError(`${this.manifest.name} isn't running.`)
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer)
        this.pending.delete(id)
        signal?.removeEventListener('abort', onAbort)
      }
      // Nobody waits for the answer any more: the worker stops the call's downloads (see runner.ts).
      const cancel = () => frame.post(this.key, { id, cancel: true })
      const onAbort = () => {
        finish()
        cancel()
        reject(signal?.reason ?? new Error('Aborted'))
      }
      const timer = setTimeout(() => {
        finish()
        reject(new PluginError(`${this.manifest.name} took too long to answer.`))
        if (method === 'ping') return
        cancel()
        this.checkStuck(`${method} didn't answer within ${timeoutMs / 1000} s`)
      }, timeoutMs)
      this.pending.set(id, {
        resolve: value => {
          finish()
          resolve(value)
        },
        reject: error => {
          finish()
          reject(error)
        },
        timer
      })
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      frame.post(this.key, { id, method, args })
    })
  }

  /**
   * After a call timed out: a worker stuck in a loop would burn a core forever, so it is stopped when it doesn't
   * answer a ping either. One that only waits on a slow site keeps running, warm for the next call.
   */
  private checkStuck(reason: string): void {
    const run = this.run
    // Nothing to check when it was already stopped; a ping would only start it again.
    if (this.checking || !run) return
    this.checking = true
    void this.request('ping', undefined, PING_TIMEOUT_MS).then(
      () => {
        this.checking = false
      },
      () => {
        this.checking = false
        // A worker started since then is a new one; it isn't the one that got stuck.
        if (this.run === run) this.stop(`${reason}, and it no longer answers`)
      }
    )
  }

  /** The shape is checked: the sender is untrusted code. */
  receive(message: unknown): void {
    if (typeof message !== 'object' || message === null) return
    const data = message as Record<string, unknown>
    if (typeof data.fetch === 'number') {
      this.startFetch(data.fetch, data.request)
      return
    }
    if (typeof data.fetchAbort === 'number') {
      this.abortFetch(data.fetchAbort)
      return
    }

    const { id, ok, value, error } = data
    if (typeof id !== 'number' || typeof ok !== 'boolean') return
    const failure = (text: unknown) =>
      new PluginError(`${this.manifest.name}: ${String(text ?? 'failed')}`.slice(0, MAX_ERROR))
    if (id === 0) {
      // Load status of the plugin module. A second report, or one after the load, changes nothing.
      const loading = this.onLoaded
      if (!loading) return
      if (ok) {
        loading.resolve()
        return
      }
      const err = failure(error)
      loading.reject(err)
      this.stop(`its code failed to load: ${err.message}`)
      return
    }
    const entry = this.pending.get(id)
    if (!entry) return
    let size = Infinity
    try {
      size = JSON.stringify(message).length
    } catch {
      // not serialisable → treated as too large
    }
    if (size > MAX_REPLY_CHARS) entry.reject(failure('The plugin returned too much data.'))
    else if (ok) entry.resolve(value)
    else entry.reject(failure(error))
  }

  dispose(): void {
    this.disposed = true
    this.stop()
  }

  private stop(reason?: string): void {
    if (reason) console.warn(`[plugins] ${this.manifest.id}: stopping the plugin: ${reason}`)
    if (this.startTimer) clearTimeout(this.startTimer)
    this.startTimer = null
    this.onLoaded?.reject(new PluginError(`${this.manifest.name} stopped.`))
    this.onLoaded = null
    for (const entry of [...this.pending.values()]) entry.reject(new PluginError(`${this.manifest.name} stopped.`))
    this.pending.clear()
    for (const controller of this.fetches.values()) controller.abort()
    this.fetches.clear()
    this.frame?.stop(this.key)
    this.frame = null
    this.started = null
    this.run = null
  }

  private abortFetch(n: number): void {
    // Dropped from the map first, so the proxy's failure is not sent back to a plugin that no longer waits for it.
    const controller = this.fetches.get(n)
    this.fetches.delete(n)
    controller?.abort()
  }

  private startFetch(n: number, request: unknown): void {
    const frame = this.frame
    if (!frame || this.fetches.has(n)) return
    const controller = new AbortController()
    this.fetches.set(n, controller)
    // Nothing goes back once the worker aborted it, the plugin stopped, or a newer worker reuses the number.
    const reply = (answer: Record<string, unknown>) => {
      if (this.fetches.get(n) !== controller) return
      this.fetches.delete(n)
      frame.post(this.key, { fetchReply: n, ...answer })
    }
    this.deps.fetch(request, controller.signal).then(
      response => reply({ ok: true, response }),
      error =>
        reply({
          ok: false,
          // PluginError messages are written for users; anything else may carry internals.
          error: (error instanceof PluginError
            ? error.message
            : `${this.manifest.name} couldn’t complete a request.`
          ).slice(0, MAX_ERROR)
        })
    )
  }

  private start(): Promise<void> {
    if (this.started) return this.started
    const run = {}
    this.run = run
    const started = new Promise<void>((resolve, reject) => {
      const failToStart = (why: string) => {
        reject(new PluginError(`${this.manifest.name} failed to start.`))
        this.stop(why)
      }
      this.startTimer = setTimeout(
        () => failToStart(`it didn't start within ${START_TIMEOUT_MS / 1000} s`),
        START_TIMEOUT_MS
      )
      this.onLoaded = {
        resolve: () => {
          if (this.startTimer) clearTimeout(this.startTimer)
          this.startTimer = null
          this.onLoaded = null
          resolve()
        },
        reject: error => {
          if (this.startTimer) clearTimeout(this.startTimer)
          this.startTimer = null
          this.onLoaded = null
          reject(error)
        }
      }
      this.deps.frame().then(
        frame => {
          if (this.run !== run) return
          this.frame = frame
          frame.start(this.key, workerSource(this.code))
        },
        () => {
          if (this.run === run) failToStart('the plugin frame did not open')
        }
      )
    })
    this.started = started
    started.catch(() => {}) // surfaced to callers of call()
    return started
  }
}

export class PhonePlugins {
  private readonly deps: {
    openFrame: (onMessage: (key: string, message: unknown) => void) => Promise<PluginFrameLike>
    fetch: typeof fetch
    userAgent: string
  }
  private readonly hosts = new Map<string, { sha: string; host: PhonePluginHost }>()
  private frame: Promise<PluginFrameLike> | null = null

  constructor(deps: {
    openFrame: (onMessage: (key: string, message: unknown) => void) => Promise<PluginFrameLike>
    fetch: typeof fetch
    userAgent: string
  }) {
    this.deps = deps
  }

  runtime(manifest: PluginManifest, code: string, codeSha256: string): PluginRuntime {
    const existing = this.hosts.get(manifest.id)
    if (existing?.sha === codeSha256) return existing.host
    existing?.host.dispose()
    const pluginFetch = createPluginFetch(manifest, {
      fetch: this.deps.fetch,
      userAgent: this.deps.userAgent,
      // Only a plugin that signs in keeps cookies (in memory, per plugin).
      jar: manifest.session ? new CookieJar() : null
    })
    const host = new PhonePluginHost(manifest, code, codeSha256, { frame: () => this.openFrame(), fetch: pluginFetch })
    this.hosts.set(manifest.id, { sha: codeSha256, host })
    return host
  }

  /** `activeIds` holds provider ids (`plugin-<id>`). */
  retain(activeIds: Set<string>): void {
    for (const [id, entry] of this.hosts) {
      if (activeIds.has(`plugin-${id}`)) continue
      entry.host.dispose()
      this.hosts.delete(id)
    }
  }

  private openFrame(): Promise<PluginFrameLike> {
    if (this.frame) return this.frame
    const opening = this.deps.openFrame((key, message) => {
      for (const { host } of this.hosts.values()) if (host.key === key) return host.receive(message)
    })
    this.frame = opening
    opening.catch(() => {
      if (this.frame === opening) this.frame = null
    })
    return opening
  }
}
