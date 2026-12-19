// The page's end of the plugin frame (public/plugin-frame.html): a hidden iframe with an opaque origin (sandbox without
// allow-same-origin), reached only through one MessagePort. The frame starts the plugin workers; this only talks to it.

import type { PluginFrameLike } from './host.ts'

/** Adds the frame to the page, connects the port, and passes on what the frame relays as `(key, message)`. */
export function openPluginFrame(onMessage: (key: string, message: unknown) => void): Promise<PluginFrameLike> {
  return new Promise(resolve => {
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('aria-hidden', 'true')
    iframe.tabIndex = -1
    iframe.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden;pointer-events:none'
    iframe.src = '/plugin-frame.html'
    iframe.addEventListener('load', () => {
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = ({ data }) => {
        // The frame is only a relay, but a plugin controls what it relays: anything of another shape is dropped.
        if (typeof data !== 'object' || data === null || typeof data.key !== 'string') return
        onMessage(data.key, data.message)
      }
      iframe.contentWindow?.postMessage({ type: 'connect' }, '*', [port2])
      resolve({
        start: (key, source) => port1.postMessage({ type: 'start', key, source }),
        post: (key, message) => port1.postMessage({ type: 'post', key, message }),
        stop: key => port1.postMessage({ type: 'stop', key })
      })
    })
    document.body.append(iframe)
  })
}
