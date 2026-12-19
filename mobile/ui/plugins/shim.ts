import type { PluginRequest } from './proxy.ts'

export interface ShimScope {
  postMessage(message: unknown): void
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
  fetch: typeof fetch
}

/**
 * Gives a plugin worker a `fetch` that posts each request to the main page and waits for its reply. It is a convenience
 * for well-behaved plugins, not a security boundary: the proxy checks every request again.
 *
 * It is pasted into the worker source as `(${installFetchShim.toString()})(self)`, so it must not use anything outside
 * itself: no imports of values, no module-level constants or helpers.
 */
export function installFetchShim(scope: ShimScope): void {
  const pending = new Map<
    number,
    { method: string; resolve: (response: Response) => void; reject: (error: unknown) => void }
  >()
  let counter = 0

  // Registered on arrival, not at plugin load, so replies that come while the plugin module is still loading are served.
  scope.addEventListener('message', event => {
    const data = event.data
    if (data === null || typeof data !== 'object' || typeof data.fetchReply !== 'number') return
    // The runner's own onmessage must never see a reply, even one for a call that was already aborted.
    event.stopImmediatePropagation()
    const call = pending.get(data.fetchReply)
    if (!call) return
    pending.delete(data.fetchReply)

    if (!data.ok) {
      call.reject(new TypeError(String(data.error)))
      return
    }
    const { status, statusText, url, headers, body } = data.response
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      call.reject(new TypeError(`The server answered with an unusable status (${status}).`))
      return
    }
    try {
      const empty = status === 204 || status === 205 || status === 304 || call.method === 'HEAD'
      const response = new Response(empty ? null : body, { status, statusText, headers })
      Object.defineProperty(response, 'url', { value: url })
      call.resolve(response)
    } catch (error) {
      call.reject(new TypeError(String((error as Error).message)))
    }
  })

  scope.fetch = (input, init) =>
    new Promise<Response>((resolve, reject) => {
      let request: Request
      try {
        request = new Request(input, init)
      } catch (error) {
        reject(error)
        return
      }
      const signal = request.signal
      if (signal.aborted) {
        reject(signal.reason)
        return
      }

      const id = ++counter
      let posted = false
      const onAbort = () => {
        if (!pending.delete(id)) return
        if (posted) scope.postMessage({ fetchAbort: id })
        reject(signal.reason)
      }
      const call = {
        method: request.method,
        resolve: (response: Response) => {
          signal.removeEventListener('abort', onAbort)
          resolve(response)
        },
        reject: (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          reject(error)
        }
      }
      pending.set(id, call)
      signal.addEventListener('abort', onAbort)

      const bodyless = request.method === 'GET' || request.method === 'HEAD'
      void (bodyless ? Promise.resolve(undefined) : request.arrayBuffer()).then(
        body => {
          if (!pending.has(id)) return
          const message: PluginRequest = {
            url: request.url,
            method: request.method,
            headers: [...request.headers.entries()]
          }
          if (body && body.byteLength > 0) message.body = body
          posted = true
          scope.postMessage({ fetch: id, request: message })
        },
        error => {
          if (pending.delete(id)) call.reject(error)
        }
      )
    })
}
