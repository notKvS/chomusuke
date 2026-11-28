const { invoke, addPluginListener } = window.__TAURI__.core

const status = document.getElementById('status')
const track = document.getElementById('track')
const toggle = document.getElementById('toggle')
const time = document.getElementById('time')
const seek = document.getElementById('seek')

let state = { playing: false, position: 0, duration: 0 }
let receivedAt = 0
let dragging = false

// The player only reports position when something changes, so it is advanced here while playing.
const position = () =>
  Math.min(
    state.playing ? state.position + (performance.now() - receivedAt) / 1000 : state.position,
    state.duration || Number.POSITIVE_INFINITY
  )

const clock = seconds => {
  const s = Math.floor(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function render() {
  const at = position()
  time.textContent = `${clock(at)} / ${clock(state.duration)}`
  if (!dragging) seek.value = at
}
setInterval(render, 250)

function showError(err) {
  status.textContent = `Failed: ${err}`
}

async function start() {
  const url = await invoke('test_track')
  await addPluginListener('player', 'state', next => {
    state = next
    receivedAt = performance.now()
    toggle.textContent = next.playing ? 'Pause' : 'Play'
    seek.max = next.duration
    track.textContent = next.title ?? ''
    status.textContent = next.error ? `Playback error: ${next.error}` : next.buffering ? 'Buffering…' : 'Ready'
    render()
  })
  // The same track twice, so moving on to the next one can be checked with the screen off.
  await invoke('plugin:player|set_queue', {
    tracks: [
      { url, title: 'Test tone (1 of 2)', artist: 'Chomusuke' },
      { url, title: 'Test tone (2 of 2)', artist: 'Chomusuke' }
    ],
    start: 0
  })
  toggle.disabled = false
  seek.disabled = false
}

toggle.addEventListener('click', () => {
  invoke(state.playing ? 'plugin:player|pause' : 'plugin:player|play').catch(showError)
})
seek.addEventListener('input', () => {
  dragging = true
})
seek.addEventListener('change', () => {
  dragging = false
  invoke('plugin:player|seek', { position: Number(seek.value) }).catch(showError)
})

start().catch(showError)
