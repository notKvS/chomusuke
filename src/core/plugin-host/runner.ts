// The module source of a plugin worker: it loads the plugin and answers its calls. Shared by the desktop plugin
// window and the phone's plugin frame, so a plugin behaves the same on both.

/** `codeUrl` is a JavaScript expression for the plugin's module URL: the desktop passes JSON.stringify(url), the phone a variable. */
export function runnerSource(codeUrl: string): string {
  return `
const send = message => self.postMessage(message)
const errorText = error => String((error && error.message) || error).slice(0, 300)
// A cancelled call (a search replaced by a newer one) should stop its downloads, but plugins call fetch without a
// signal and calls share the worker. So each fetch belongs to the calls running when it started, and is aborted once
// all of those were cancelled; one still wanted by a call that wasn't keeps going.
const calls = new Map()
const plainFetch = self.fetch.bind(self)
self.fetch = (input, init) => {
  // Older Android WebViews lack AbortSignal.any: requests there run to the end, as before.
  if (typeof AbortSignal.any !== 'function') return plainFetch(input, init)
  const owners = new Set([...calls.values()].filter(call => !call.cancelled))
  if (owners.size === 0) {
    // Only cancelled calls are running: the request is theirs, and nobody waits for it.
    if (calls.size > 0) return Promise.reject(new Error('Cancelled'))
    return plainFetch(input, init)
  }
  const controller = new AbortController()
  const request = { controller, owners }
  for (const call of owners) call.fetches.add(request)
  const signals = [controller.signal, init && init.signal, input instanceof Request ? input.signal : undefined]
  return plainFetch(input, { ...init, signal: AbortSignal.any(signals.filter(Boolean)) }).finally(() => {
    for (const call of owners) call.fetches.delete(request)
  })
}
const cancel = id => {
  const call = calls.get(id)
  if (!call) return
  call.cancelled = true
  for (const request of call.fetches) {
    request.owners.delete(call)
    if (request.owners.size === 0) request.controller.abort(new Error('Cancelled'))
  }
}
let plugin
try {
  plugin = (await import(${codeUrl})).default
  if (!plugin || (typeof plugin.search !== 'function' && typeof plugin.browse !== 'function'))
    throw new Error('The plugin has no search() or browse() function.')
} catch (error) {
  send({ id: 0, ok: false, error: errorText(error) })
  throw error
}
self.onmessage = async ({ data }) => {
  const { id, method, args } = data
  if (data.cancel === true) return cancel(id)
  // Answered only while the worker's event loop is free: a host asks this to tell slow requests from a stuck loop.
  if (method === 'ping') return send({ id, ok: true, value: true })
  calls.set(id, { cancelled: false, fetches: new Set() })
  try {
    if (method === 'test' && typeof plugin.test !== 'function') return send({ id, ok: true, value: true })
    if (typeof plugin[method] !== 'function') throw new Error(method + '() is not supported.')
    send({ id, ok: true, value: await plugin[method](args) })
  } catch (error) {
    send({ id, ok: false, error: errorText(error) })
  } finally {
    calls.delete(id)
  }
}
send({ id: 0, ok: true })
`
}
