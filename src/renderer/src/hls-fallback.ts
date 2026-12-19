import { HLS_MIME } from '../../core/hls.ts'

// Structural stand-ins for the DOM's audio element: this module is also checked by the DOM-less node project
// (through its test). The player's `AudioOutput` and a real <audio> both fit.
export interface MediaOutput {
  src: string
  readonly paused: boolean
  play(): Promise<void>
  /** Only a browser has it; the phone's native player doesn't */
  canPlayType?(type: string): string
}

/** The part of an hls.js instance the player uses, with its error event reduced to what the player acts on. */
export interface HlsLike {
  loadSource(url: string): void
  attachMedia(media: MediaOutput): void
  destroy(): void
  /** `media` is true for a fatal decoding error, which hls.js can often recover from */
  onFatalError(callback: (media: boolean) => void): void
  recoverMediaError(): void
}

/** The part of the hls.js module `createHlsJs` needs. */
export interface HlsJsClass {
  new (config: {
    enableWorker: boolean
  }): {
    loadSource(url: string): void
    attachMedia(media: MediaOutput): void
    destroy(): void
    recoverMediaError(): void
    on(event: string, callback: (event: string, data: { fatal: boolean; type: string }) => void): void
  }
  Events: { ERROR: string }
  ErrorTypes: { MEDIA_ERROR: string }
}

/**
 * hls.js behind `HlsLike`. Its transmux worker is built from a blob: URL, which the page's CSP (script-src 'self', no
 * worker-src) blocks, so it runs on the main thread.
 */
export function createHlsJs(Hls: HlsJsClass): HlsLike {
  const hls = new Hls({ enableWorker: false })
  return {
    loadSource: url => hls.loadSource(url),
    attachMedia: media => hls.attachMedia(media),
    destroy: () => hls.destroy(),
    recoverMediaError: () => hls.recoverMediaError(),
    onFatalError: callback =>
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) callback(data.type === Hls.ErrorTypes.MEDIA_ERROR)
      })
  }
}

async function loadHlsJs(): Promise<HlsLike> {
  const { default: Hls } = await import('hls.js')
  return createHlsJs(Hls as unknown as HlsJsClass)
}

/**
 * Points the output at a track. A browser that can't play HLS itself (`canPlayType` answers '') gets hls.js, loaded on
 * demand; everything else — plain files, a browser with native HLS, the phone's native player — just gets the URL.
 * A play() requested right after this one still plays. A failure of hls.js (it can't load, or a fatal playback error
 * after one recovery try) reaches `onError` as a sentence for the user, since the element itself reports none of that.
 * Returns what undoes it: call it before the next track.
 */
export function attachSource(
  audio: MediaOutput,
  url: string,
  hls: boolean,
  load: () => Promise<HlsLike> = loadHlsJs,
  onError: (reason: string) => void = () => {}
): () => void {
  const needsHlsJs = hls && audio.canPlayType?.(HLS_MIME) === ''
  if (!needsHlsJs) {
    audio.src = url
    return () => {}
  }

  let instance: HlsLike | undefined
  let detached = false
  const fail = (reason: string) => {
    if (detached) return
    detached = true
    instance?.destroy()
    onError(reason)
  }
  load().then(
    hlsJs => {
      if (detached) return hlsJs.destroy()
      instance = hlsJs
      let recovered = false
      hlsJs.onFatalError(media => {
        if (media && !recovered) {
          recovered = true
          hlsJs.recoverMediaError()
        } else fail('Its source isn’t sending the audio right now.')
      })
      // Attaching starts a new load, which cancels a play() made meanwhile: pick it up again.
      const resume = !audio.paused
      hlsJs.attachMedia(audio)
      hlsJs.loadSource(url)
      if (resume) audio.play().catch(() => {})
    },
    (err: unknown) => {
      console.warn('hls.js failed to load:', err)
      fail('This player couldn’t load what it needs to play streams.')
    }
  )
  return () => {
    detached = true
    instance?.destroy()
  }
}
