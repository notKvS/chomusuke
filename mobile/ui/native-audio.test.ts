import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { NativeAudio, type NativeState } from './native-audio.ts'

const URL_A = 'http://127.0.0.1:3030/torrents/0/stream/1'
const EVENTS = [
  'play',
  'playing',
  'pause',
  'waiting',
  'canplay',
  'timeupdate',
  'progress',
  'durationchange',
  'ended',
  'error'
]
const idle: NativeState = {
  playing: false,
  playWhenReady: false,
  buffering: false,
  ended: false,
  position: 0,
  duration: 0,
  buffered: 0,
  index: 0,
  title: null,
  error: null
}

// What the native player reports while it plays, and once it has played to the end.
const playing = { playing: true, playWhenReady: true }
const atEnd = { playWhenReady: true, ended: true, position: 180, duration: 180 }

beforeEach(() => mock.timers.enable({ apis: ['setInterval', 'Date'] }))
afterEach(() => mock.timers.reset())

function setup() {
  const calls: [string, unknown][] = []
  let emit: (state: NativeState) => void = () => {}
  const audio = new NativeAudio({
    invoke: async (cmd, args) => {
      calls.push([cmd, args])
    },
    listen: cb => {
      emit = cb
    }
  })
  const events: string[] = []
  for (const name of EVENTS) audio.addEventListener(name, () => events.push(name))
  const state = (patch: Partial<NativeState>) => emit({ ...idle, ...patch })
  const count = (name: string) => events.filter(event => event === name).length
  return { audio, calls, events, state, count }
}

test('setting src queues the track', () => {
  const { audio, calls } = setup()
  audio.describe({ title: 'Song', artist: 'Band' })
  audio.src = URL_A
  assert.equal(audio.src, URL_A)
  assert.deepEqual(calls, [
    ['plugin:player|set_queue', { tracks: [{ url: URL_A, title: 'Song', artist: 'Band', hls: false }], start: 0 }]
  ])
})

test('passes hls to set_queue', () => {
  const { audio, calls } = setup()
  audio.describe({ title: 'a', hls: true })
  audio.src = 'u'
  assert.deepEqual(calls, [
    ['plugin:player|set_queue', { tracks: [{ url: 'u', title: 'a', artist: undefined, hls: true }], start: 0 }]
  ])
})

test('states before the first track are ignored', () => {
  const { audio, events, state } = setup()
  state({ ...playing, position: 42, duration: 180 })
  state({ error: 'Source error' })
  assert.deepEqual(events, [])
  assert.equal(audio.paused, true)
  assert.equal(audio.currentTime, 0)
  assert.equal(audio.error, null)
})

test('setting the same src again restarts it', () => {
  const { audio, calls, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 179.9, duration: 180 })
  state(atEnd)
  audio.src = URL_A
  assert.equal(calls.filter(([cmd]) => cmd === 'plugin:player|set_queue').length, 2)
  assert.equal(audio.paused, true)
  assert.equal(audio.currentTime, 0)
  state({ ...playing, position: 179.9, duration: 180 })
  state(atEnd)
  assert.equal(count('ended'), 2)
})

test('a playing state fires playing and durationchange', () => {
  const { audio, events, state } = setup()
  audio.src = URL_A
  state({ ...playing, duration: 180 })
  assert.ok(events.includes('playing'))
  assert.ok(events.includes('durationchange'))
  assert.equal(audio.paused, false)
  assert.equal(audio.duration, 180)
})

test('an unknown duration reads as NaN, like an <audio> element', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ playWhenReady: true, buffering: true })
  assert.ok(Number.isNaN(audio.duration))
  assert.equal(count('durationchange'), 0)
})

test('paused follows the native play request', async () => {
  const { audio, calls, events, state } = setup()
  audio.src = URL_A
  await audio.play()
  assert.equal(audio.paused, true)
  assert.deepEqual(calls.at(-1), ['plugin:player|play', undefined])
  state({ playWhenReady: true, buffering: true })
  assert.equal(audio.paused, false)
  assert.deepEqual(events, ['play', 'waiting', 'timeupdate'])
  state({ ...playing, duration: 180 })
  assert.equal(audio.paused, false)
  assert.ok(events.includes('canplay'))
  assert.ok(events.includes('playing'))
})

test('toggling while buffering pauses', () => {
  const { audio, calls, state } = setup()
  audio.src = URL_A
  state({ playWhenReady: true, buffering: true })
  // usePlayer's toggle
  if (audio.paused) void audio.play()
  else audio.pause()
  assert.deepEqual(calls.at(-1), ['plugin:player|pause', undefined])
})

test('buffering mid-track fires waiting, not pause', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 30, duration: 180 })
  state({ playWhenReady: true, buffering: true, position: 31, duration: 180 })
  assert.equal(count('waiting'), 1)
  assert.equal(count('pause'), 0)
  assert.equal(audio.paused, false)
})

test('a pause from the system fires pause', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 30, duration: 180 })
  state({ position: 31, duration: 180 })
  assert.equal(count('pause'), 1)
  assert.equal(count('ended'), 0)
  assert.equal(audio.paused, true)
})

test('a pause during a stall fires pause', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 30, duration: 180 })
  state({ playWhenReady: true, buffering: true, position: 31, duration: 180 })
  state({ buffering: true, position: 31, duration: 180 })
  state({ position: 31, duration: 180 })
  assert.equal(count('pause'), 1)
  assert.equal(audio.paused, true)
})

test('pause sends the command', () => {
  const { audio, calls } = setup()
  audio.src = URL_A
  audio.pause()
  assert.deepEqual(calls.at(-1), ['plugin:player|pause', undefined])
})

test('ended fires once when the player reports ended', () => {
  const { audio, state, count, events } = setup()
  audio.src = URL_A
  state({ ...playing, position: 179, duration: 180 })
  state(atEnd)
  state(atEnd)
  assert.equal(count('ended'), 1)
  assert.equal(audio.paused, true)
  assert.ok(events.lastIndexOf('pause') < events.indexOf('ended'))
})

test('a pause near the end does not fire ended', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 179, duration: 180 })
  state({ position: 179.6, duration: 180 })
  audio.currentTime = 179.9
  state({ position: 179.9, duration: 180 })
  assert.equal(count('ended'), 0)
  assert.equal(count('pause'), 1)
})

test('a stale end state after a new src does not end the new track', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 179.9, duration: 180 })
  state(atEnd)
  audio.src = `${URL_A}2`
  state(atEnd)
  assert.equal(count('ended'), 1)
})

test('play after the end starts the track over', async () => {
  const { audio, calls, state } = setup()
  audio.src = URL_A
  state({ ...playing, position: 179.9, duration: 180 })
  state(atEnd)
  await audio.play()
  assert.deepEqual(calls.slice(-2), [
    ['plugin:player|seek', { position: 0 }],
    ['plugin:player|play', undefined]
  ])
})

test('currentTime set seeks in seconds', () => {
  const { audio, calls, state } = setup()
  const seeked: string[] = []
  audio.addEventListener('seeked', () => seeked.push('seeked'))
  audio.src = URL_A
  state({ position: 10, duration: 180 })
  audio.currentTime = 42.5
  assert.deepEqual(calls.at(-1), ['plugin:player|seek', { position: 42.5 }])
  assert.equal(audio.currentTime, 42.5)
  assert.equal(seeked.length, 1)
})

test('the position advances while playing', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ ...playing, position: 10, duration: 180 })
  const before = count('timeupdate')
  mock.timers.tick(1000)
  assert.equal(audio.currentTime, 11)
  assert.equal(count('timeupdate') - before, 4)
  state({ position: 11, duration: 180 })
  mock.timers.tick(1000)
  assert.equal(audio.currentTime, 11)
})

test('buffered progress fires progress', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  assert.equal(audio.buffered.length, 0)
  state({ playWhenReady: true, buffering: true, buffered: 60, duration: 180 })
  assert.equal(count('progress'), 1)
  assert.equal(audio.buffered.length, 1)
  assert.equal(audio.buffered.end(0), 60)
})

test('a player error fires error', () => {
  const { audio, state, count } = setup()
  audio.src = URL_A
  state({ error: 'Source error' })
  state({ error: 'Source error' })
  assert.equal(count('error'), 1)
  assert.equal(audio.error?.message, 'Source error')
  assert.equal(audio.paused, true)
})

test('volume and muted are stored and fire volumechange', () => {
  const { audio, calls } = setup()
  let changes = 0
  audio.addEventListener('volumechange', () => changes++)
  audio.volume = 0.5
  audio.muted = true
  assert.equal(audio.volume, 0.5)
  assert.equal(audio.muted, true)
  assert.equal(changes, 2)
  assert.deepEqual(calls, [])
})
