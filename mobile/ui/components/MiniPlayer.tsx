import type { CSSProperties } from 'react'
import { Cover } from '../../../src/renderer/src/components/Cover'
import { Icon } from '../../../src/renderer/src/components/Icon'
import { usePlaybackTime } from '../../../src/renderer/src/playbackTime'
import type { Player } from '../../../src/renderer/src/usePlayer'

/** The playing track above the tabs, with play/pause and a progress line; tapping it opens Now Playing. */
export function MiniPlayer({ player, onOpen }: { player: Player; onOpen: () => void }) {
  const { state, track } = player
  const { currentTime } = usePlaybackTime(player.time)
  if (!track || !state.album) return null

  const played = state.duration > 0 ? Math.min(1, currentTime / state.duration) : 0
  return (
    <div className="mini-player">
      <span className="mini-player__progress" style={{ '--played': `${played * 100}%` } as CSSProperties} />
      <button type="button" className="mini-player__open" onClick={onOpen} aria-label={`Now playing: ${track.title}`}>
        <Cover src={state.album.coverUrl} size={40} className="mini-player__cover" />
        <span className="mini-player__text">
          <span className="mini-player__title">{track.title}</span>
          <span className="mini-player__artist">{track.artist ?? state.album.artist ?? state.album.title}</span>
        </span>
      </button>
      <button
        type="button"
        className="icon-button mini-player__play"
        onClick={player.toggle}
        aria-label={state.isPlaying ? 'Pause' : 'Play'}
      >
        {state.isBuffering && <span className="spinner spinner--ring" aria-hidden="true" />}
        <Icon name={state.isPlaying ? 'pause' : 'play'} size={26} />
      </button>
    </div>
  )
}
