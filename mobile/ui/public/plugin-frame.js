// The relay inside the sandboxed plugin frame: it starts plugin workers and forwards messages over one MessagePort.
// All checks happen on the main page; this only moves messages.
// Tauri injects its IPC (window.ipc, __TAURI_INTERNALS__) into this frame too, so anything that runs here can reach
// native commands. The relay must therefore never evaluate, import or load anything it receives, except as the blob
// source of a worker (which has no IPC of its own).
let port = null
const workers = new Map()

const send = (key, message) => port.postMessage({ key, message })

// A module worker cannot be started from a blob URL in this opaque origin (the WebView refuses it), but a classic
// blob worker can, and it can import() a blob module. So the worker is a small classic bootstrap that imports the
// plugin source as a module. Messages that arrive while the plugin module is still loading are held, then replayed
// (except fetch replies, which the plugin's own fetch shim needs while it loads).
const bootstrap = source => `
const held = []
const hold = (event) => {
  if (event.data && typeof event.data === 'object' && 'fetchReply' in event.data) return
  event.stopImmediatePropagation()
  held.push(event.data)
}
self.addEventListener('message', hold)
;(async () => {
  try {
    await import(URL.createObjectURL(new Blob([${JSON.stringify(source)}], { type: 'text/javascript' })))
  } catch (error) {
    self.postMessage({ id: 0, ok: false, error: String((error && error.message) || 'The plugin failed to load.').slice(0, 300) })
  }
  self.removeEventListener('message', hold)
  for (const data of held) self.dispatchEvent(new MessageEvent('message', { data }))
})()
`

const start = (key, source) => {
  if (workers.has(key)) return
  const url = URL.createObjectURL(new Blob([bootstrap(source)], { type: 'text/javascript' }))
  const worker = new Worker(url)
  workers.set(key, worker)
  worker.onmessage = event => send(key, event.data)
  worker.onerror = event =>
    send(key, { id: 0, ok: false, error: String(event.message || 'The plugin failed to load.').slice(0, 300) })
}

window.addEventListener('message', event => {
  if (port || event.source !== window.parent || event.data?.type !== 'connect' || !event.ports[0]) return
  port = event.ports[0]
  port.onmessage = ({ data }) => {
    if (data.type === 'start') start(data.key, data.source)
    else if (data.type === 'post') workers.get(data.key)?.postMessage(data.message)
    else if (data.type === 'stop') {
      workers.get(data.key)?.terminate()
      workers.delete(data.key)
    }
  }
})
