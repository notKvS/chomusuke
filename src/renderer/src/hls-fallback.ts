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

/** The part of an hls.js instance the player uses. */
export interface HlsLike {
  loadSource(url: string): void
  attachMedia(media: MediaOutput): void
  destroy(): void
}

async function loadHlsJs(): Promise<HlsLike> {
  const { default: Hls } = await import('hls.js')
  // The output handed to attachMedia is an <audio> element whenever this path runs (the phone has no canPlayType).
  return new Hls() as unknown as HlsLike
}

/**
 * Points the output at a track. A browser that can't play HLS itself (`canPlayType` answers '') gets hls.js, loaded on
 * demand; everything else — plain files, a browser with native HLS, the phone's native player — just gets the URL.
 * A play() requested right after this one still plays. Returns what undoes it: call it before the next track.
 */
export function attachSource(
  audio: MediaOutput,
  url: string,
  hls: boolean,
  load: () => Promise<HlsLike> = loadHlsJs
): () => void {
  const needsHlsJs = hls && audio.canPlayType?.(HLS_MIME) === ''
  if (!needsHlsJs) {
    audio.src = url
    return () => {}
  }

  let instance: HlsLike | undefined
  let detached = false
  load().then(
    hlsJs => {
      if (detached) return hlsJs.destroy()
      instance = hlsJs
      // Attaching starts a new load, which cancels a play() made meanwhile: pick it up again.
      const resume = !audio.paused
      hlsJs.attachMedia(audio)
      hlsJs.loadSource(url)
      if (resume) audio.play().catch(() => {})
    },
    (err: unknown) => console.warn('hls.js failed to load:', err)
  )
  return () => {
    detached = true
    instance?.destroy()
  }
}
