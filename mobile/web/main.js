const status = document.getElementById('status')
const player = document.getElementById('player')

window.__TAURI__.core
  .invoke('test_track')
  .then(url => {
    player.src = url
    status.textContent = 'Ready: press play, then drag the bar to seek.'
  })
  .catch(err => {
    status.textContent = `Failed: ${err}`
  })

player.addEventListener('seeked', () => {
  status.textContent = `Seeked to ${player.currentTime.toFixed(1)} s`
})
player.addEventListener('error', () => {
  status.textContent = `Playback error: ${player.error?.message || player.error?.code}`
})
