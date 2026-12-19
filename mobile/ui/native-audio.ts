/** The `state` event of the Android player plugin (PlayerPlugin.kt); times in seconds. */
export interface NativeState {
  playing: boolean
  /** Whether playback is requested; stays true through a stall and at the end, false once paused. */
  playWhenReady: boolean
  buffering: boolean
  ended: boolean
  position: number
  duration: number
  buffered: number
  index: number
  title: string | null
  error: string | null
}

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

export interface NativePlayer {
  invoke: Invoke
  listen: (cb: (state: NativeState) => void) => void
}

const TICK_MS = 250

// Structural stand-ins for the DOM's TimeRanges and MediaError: this module is also checked by the DOM-less node
// project (through its test), so the `AudioOutput` check lives in native-audio-tauri.ts.
interface Ranges {
  readonly length: number
  start(index: number): number
  end(index: number): number
}

interface PlayerError {
  readonly code: number
  readonly message: string
  readonly MEDIA_ERR_ABORTED: 1
  readonly MEDIA_ERR_NETWORK: 2
  readonly MEDIA_ERR_DECODE: 3
  readonly MEDIA_ERR_SRC_NOT_SUPPORTED: 4
}

const emptyRanges: Ranges = {
  length: 0,
  start: () => {
    throw new RangeError('no buffered range')
  },
  end: () => {
    throw new RangeError('no buffered range')
  }
}

function bufferedTo(end: number): Ranges {
  if (end <= 0) return emptyRanges
  return { length: 1, start: () => 0, end: () => end }
}

function mediaError(message: string): PlayerError {
  return {
    code: 4,
    message,
    MEDIA_ERR_ABORTED: 1,
    MEDIA_ERR_NETWORK: 2,
    MEDIA_ERR_DECODE: 3,
    MEDIA_ERR_SRC_NOT_SUPPORTED: 4
  }
}

/**
 * An <audio>-shaped front for the Android Media3 player, so `usePlayer` drives it unchanged. Native `state` events
 * arrive only on player changes, so the position is extrapolated while playing.
 */
export class NativeAudio extends EventTarget {
  preload: '' | 'none' | 'metadata' | 'auto' = 'auto'
  readonly #invoke: Invoke
  #src = ''
  #meta: { title: string; artist?: string; hls?: boolean } | undefined
  #paused = true
  #playing = false
  #buffering = false
  #position = 0
  #positionAt = 0
  #duration = Number.NaN
  #bufferedEnd = 0
  #error: PlayerError | null = null
  /** Set by a playing state, so a stale end state left over from the previous track can't end the new one. */
  #canEnd = false
  /** The native player sits at the end of the track. */
  #ended = false
  #ticker: ReturnType<typeof setInterval> | undefined
  #volume = 1
  #muted = false

  constructor(player: NativePlayer) {
    super()
    this.#invoke = player.invoke
    player.listen(state => this.#onState(state))
  }

  /** Media3 shows the title and artist on the lock screen and notification; `hls` tells it the URL is a playlist. */
  describe(meta: { title: string; artist?: string; hls?: boolean }): void {
    this.#meta = meta
  }

  get src(): string {
    return this.#src
  }

  /** Always replaces the queue, so the same URL again starts the track over. */
  set src(url: string) {
    this.#src = url
    this.#stopTicking()
    this.#paused = true
    this.#playing = false
    this.#buffering = false
    this.#position = 0
    this.#positionAt = Date.now()
    this.#duration = Number.NaN
    this.#bufferedEnd = 0
    this.#error = null
    this.#canEnd = false
    this.#ended = false
    const track = { url, title: this.#meta?.title, artist: this.#meta?.artist, hls: this.#meta?.hls === true }
    void this.#send('plugin:player|set_queue', { tracks: [track], start: 0 })
  }

  async play(): Promise<void> {
    // Media3 stays at the end on play(); an <audio> element starts over.
    if (this.#ended) this.currentTime = 0
    await this.#invoke('plugin:player|play')
  }

  pause(): void {
    void this.#send('plugin:player|pause')
  }

  get paused(): boolean {
    return this.#paused
  }

  get currentTime(): number {
    if (!this.#playing) return this.#position
    const now = this.#position + (Date.now() - this.#positionAt) / 1000
    return Number.isFinite(this.#duration) ? Math.min(now, this.#duration) : now
  }

  set currentTime(position: number) {
    this.#position = position
    this.#positionAt = Date.now()
    this.#ended = false
    void this.#send('plugin:player|seek', { position })
    this.#emit('timeupdate')
    this.#emit('seeked')
  }

  get duration(): number {
    return this.#duration
  }

  get buffered(): Ranges {
    return bufferedTo(this.#bufferedEnd)
  }

  get error(): PlayerError | null {
    return this.#error
  }

  /** Stored only: the phone's volume is the system's. */
  get volume(): number {
    return this.#volume
  }

  set volume(volume: number) {
    this.#volume = volume
    this.#emit('volumechange')
  }

  get muted(): boolean {
    return this.#muted
  }

  set muted(muted: boolean) {
    this.#muted = muted
    this.#emit('volumechange')
  }

  #onState(state: NativeState): void {
    // Until the page sets a track, the native player's state belongs to no track of ours.
    if (!this.#src || this.#error) return
    const wasPlaying = this.#playing
    const wasBuffering = this.#buffering
    this.#playing = state.playing
    this.#buffering = state.buffering
    this.#position = state.position
    this.#positionAt = Date.now()
    const wasEnded = this.#ended
    this.#ended = state.ended

    if (state.error) {
      this.#stopTicking()
      this.#paused = true
      this.#error = mediaError(state.error)
      this.#emit('error')
      return
    }

    const duration = state.duration > 0 ? state.duration : Number.NaN
    if (!Object.is(duration, this.#duration)) {
      this.#duration = duration
      this.#emit('durationchange')
    }
    if (state.buffered !== this.#bufferedEnd) {
      this.#bufferedEnd = state.buffered
      this.#emit('progress')
    }
    // Like an <audio> element, `paused` follows the request, not the sound: a stall stays unpaused (it fires
    // `waiting`), a pause from the system or the lock screen pauses, and the end pauses.
    const paused = !state.playWhenReady || state.ended
    if (paused !== this.#paused) {
      this.#paused = paused
      this.#emit(paused ? 'pause' : 'play')
    }
    if (state.buffering && !wasBuffering) this.#emit('waiting')
    if (!state.buffering && wasBuffering) this.#emit('canplay')
    if (state.playing && !wasPlaying) {
      this.#canEnd = true
      this.#emit('playing')
      this.#startTicking()
    }
    if (!state.playing && wasPlaying) this.#stopTicking()
    this.#emit('timeupdate')

    if (state.ended && !wasEnded && this.#canEnd) {
      this.#canEnd = false
      this.#emit('ended')
    }
  }

  #startTicking(): void {
    this.#stopTicking()
    this.#ticker = setInterval(() => this.#emit('timeupdate'), TICK_MS)
  }

  #stopTicking(): void {
    clearInterval(this.#ticker)
    this.#ticker = undefined
  }

  #emit(type: string): void {
    this.dispatchEvent(new Event(type))
  }

  /** Logged, not thrown, like an <audio> element's setters; a track that never starts trips usePlayer's stall timer. */
  async #send(cmd: string, args?: Record<string, unknown>): Promise<void> {
    try {
      await this.#invoke(cmd, args)
    } catch (err) {
      console.warn(`[player] ${cmd} failed:`, err)
    }
  }
}
