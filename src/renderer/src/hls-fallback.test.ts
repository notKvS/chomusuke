import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachSource, createHlsJs, type HlsJsClass, type HlsLike } from './hls-fallback.ts'

const URL_A = 'http://127.0.0.1:3030/media/token/hash/0'

function fakeHls() {
  const calls: string[] = []
  let fatal: (media: boolean) => void = () => {}
  const hls: HlsLike = {
    onFatalError: callback => {
      fatal = callback
    },
    recoverMediaError: () => calls.push('recoverMediaError'),
    loadSource: url => calls.push(`loadSource ${url}`),
    attachMedia: () => calls.push('attachMedia'),
    destroy: () => calls.push('destroy')
  }
  let loads = 0
  const load = async () => {
    loads++
    return hls
  }
  return { calls, load, loads: () => loads, fatal: (media: boolean) => fatal(media) }
}

function fakeAudio(canPlayType?: (type: string) => string) {
  const audio = {
    src: '',
    paused: true,
    plays: 0,
    async play() {
      audio.paused = false
      audio.plays++
    },
    ...(canPlayType && { canPlayType })
  }
  return audio
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('native when the element can play HLS', async () => {
  const { load, loads } = fakeHls()
  const audio = fakeAudio(() => 'maybe')
  attachSource(audio, URL_A, true, load)
  await settle()
  assert.equal(audio.src, URL_A)
  assert.equal(loads(), 0)
})

test("hls.js when the element can't", async () => {
  const { calls, load, loads } = fakeHls()
  const audio = fakeAudio(type => (type === 'application/vnd.apple.mpegurl' ? '' : 'maybe'))
  attachSource(audio, URL_A, true, load)
  await settle()
  assert.equal(loads(), 1)
  assert.deepEqual(calls, ['attachMedia', `loadSource ${URL_A}`])
  assert.equal(audio.src, '')
})

test('non-HLS tracks never load hls.js', async () => {
  const { load, loads } = fakeHls()
  const audio = fakeAudio(() => '')
  attachSource(audio, URL_A, false, load)
  await settle()
  assert.equal(audio.src, URL_A)
  assert.equal(loads(), 0)
})

test('an element without canPlayType (the phone) just gets the src', async () => {
  const { load, loads } = fakeHls()
  const audio = fakeAudio()
  attachSource(audio, URL_A, true, load)
  await settle()
  assert.equal(audio.src, URL_A)
  assert.equal(loads(), 0)
})

test('detach destroys the hls.js instance', async () => {
  const { calls, load } = fakeHls()
  const detach = attachSource(
    fakeAudio(() => ''),
    URL_A,
    true,
    load
  )
  await settle()
  detach()
  assert.equal(calls.at(-1), 'destroy')
})

test('detaching before hls.js has loaded stops it from attaching', async () => {
  const { calls, load } = fakeHls()
  const detach = attachSource(
    fakeAudio(() => ''),
    URL_A,
    true,
    load
  )
  detach()
  await settle()
  assert.deepEqual(calls, ['destroy'])
})

test('a play() made before hls.js attached is played again after it', async () => {
  const { load } = fakeHls()
  const audio = fakeAudio(() => '')
  attachSource(audio, URL_A, true, load)
  await audio.play()
  await settle()
  assert.equal(audio.plays, 2)
})

test('a track paused before hls.js attached stays paused', async () => {
  const { load } = fakeHls()
  const audio = fakeAudio(() => '')
  attachSource(audio, URL_A, true, load)
  await settle()
  assert.equal(audio.plays, 0)
})

test('detach does nothing for a native source', () => {
  attachSource(
    fakeAudio(() => 'maybe'),
    URL_A,
    true
  )()
})

test('a fatal media error gets one recovery try, then is reported and hls.js destroyed', async () => {
  const { calls, load, fatal } = fakeHls()
  const errors: string[] = []
  attachSource(
    fakeAudio(() => ''),
    URL_A,
    true,
    load,
    reason => errors.push(reason)
  )
  await settle()
  fatal(true)
  assert.deepEqual(errors, [])
  assert.equal(calls.at(-1), 'recoverMediaError')
  fatal(true)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /isn’t sending the audio/)
  assert.equal(calls.at(-1), 'destroy')
})

test('any other fatal error is reported at once', async () => {
  const { calls, load, fatal } = fakeHls()
  const errors: string[] = []
  attachSource(
    fakeAudio(() => ''),
    URL_A,
    true,
    load,
    reason => errors.push(reason)
  )
  await settle()
  fatal(false)
  assert.equal(errors.length, 1)
  assert.ok(!calls.includes('recoverMediaError'))
  assert.equal(calls.at(-1), 'destroy')
})

test('errors after detaching are not reported', async () => {
  const { load, fatal } = fakeHls()
  const errors: string[] = []
  const detach = attachSource(
    fakeAudio(() => ''),
    URL_A,
    true,
    load,
    reason => errors.push(reason)
  )
  await settle()
  detach()
  fatal(false)
  assert.deepEqual(errors, [])
})

test("a hls.js that can't be loaded is reported", async () => {
  const errors: string[] = []
  const warn = console.warn
  console.warn = () => {}
  try {
    attachSource(
      fakeAudio(() => ''),
      URL_A,
      true,
      () => Promise.reject(new Error('chunk')),
      reason => errors.push(reason)
    )
    await settle()
  } finally {
    console.warn = warn
  }
  assert.equal(errors.length, 1)
  assert.match(errors[0], /couldn’t load/)
})

test('hls.js is built without its blob: worker, and its fatal errors are passed on', () => {
  const configs: unknown[] = []
  const handlers: Record<string, (event: string, data: { fatal: boolean; type: string }) => void> = {}
  class FakeHls {
    static Events = { ERROR: 'hlsError' }
    static ErrorTypes = { MEDIA_ERROR: 'mediaError' }
    constructor(config: { enableWorker: boolean }) {
      configs.push(config)
    }
    loadSource() {}
    attachMedia() {}
    destroy() {}
    recoverMediaError() {}
    on(event: string, callback: (event: string, data: { fatal: boolean; type: string }) => void) {
      handlers[event] = callback
    }
  }
  const seen: boolean[] = []
  createHlsJs(FakeHls as unknown as HlsJsClass).onFatalError(media => seen.push(media))
  assert.deepEqual(configs, [{ enableWorker: false }])
  handlers.hlsError('hlsError', { fatal: false, type: 'networkError' })
  handlers.hlsError('hlsError', { fatal: true, type: 'mediaError' })
  handlers.hlsError('hlsError', { fatal: true, type: 'networkError' })
  assert.deepEqual(seen, [true, false])
})
