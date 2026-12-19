import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachSource, type HlsLike } from './hls-fallback.ts'

const URL_A = 'http://127.0.0.1:3030/media/token/hash/0'

function fakeHls() {
  const calls: string[] = []
  const hls: HlsLike = {
    loadSource: url => calls.push(`loadSource ${url}`),
    attachMedia: () => calls.push('attachMedia'),
    destroy: () => calls.push('destroy')
  }
  let loads = 0
  const load = async () => {
    loads++
    return hls
  }
  return { calls, load, loads: () => loads }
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
