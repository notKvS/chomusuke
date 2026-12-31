// The module source of a plugin worker: it loads the plugin and answers its calls. Shared by the desktop plugin
// window and the phone's plugin frame, so a plugin behaves the same on both.

/** `codeUrl` is a JavaScript expression for the plugin's module URL: the desktop passes JSON.stringify(url), the phone a variable. */
export function runnerSource(codeUrl: string): string {
  return `
const send = message => self.postMessage(message)
const errorText = error => String((error && error.message) || error).slice(0, 300)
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
  // Answered only while the worker's event loop is free: a host asks this to tell slow requests from a stuck loop.
  if (method === 'ping') return send({ id, ok: true, value: true })
  try {
    if (method === 'test' && typeof plugin.test !== 'function') return send({ id, ok: true, value: true })
    if (typeof plugin[method] !== 'function') throw new Error(method + '() is not supported.')
    send({ id, ok: true, value: await plugin[method](args) })
  } catch (error) {
    send({ id, ok: false, error: errorText(error) })
  }
}
send({ id: 0, ok: true })
`
}
