import { type CSSProperties, useEffect, useRef } from 'react'
import { formatSpeed, formatTime, plural } from '../format'
import { usePlaybackTime } from '../playbackTime'
import type { Appearance } from '../theme/appearance'
import type { Player } from '../usePlayer'
import type { Playlists } from '../usePlaylists'
import type { Ratings } from '../useRatings'
import { useTorrentStats } from '../useTorrentStats'
import { AddToPlaylist } from './AddToPlaylist'
import { ArtistLink } from './ArtistLink'
import { Cover } from './Cover'
import { Icon } from './Icon'
import { RateButtons } from './RateButtons'
import { seekPicture } from './seekThumbs'
import './PlayerBar.css'

interface Props {
  player: Player
  onOpenAlbum: () => void
  ratings: Ratings
  playlists: Playlists
  /** What rides the seek bar (the "Seek bar" appearance setting). */
  seekThumb: Appearance['seekThumb']
  /** Set while a playlist (or the liked list) is playing across albums */
  queue?: { label: string; hasNext: boolean; hasPrev: boolean }
  lyricsOpen: boolean
  queueOpen: boolean
  onToggleLyrics: () => void
  onToggleQueue: () => void
  /** Opens Now Playing full screen: from the button, or a click anywhere on the bar that isn't a control. */
  onExpand: () => void
}

/**
 * The bar at the bottom while something plays: transport, seek bar, now playing, rating, swarm and volume. Renders
 * nothing until a track is loaded. Previous/next also step through `queue` when a playlist spans several albums.
 */
export function PlayerBar({
  player,
  onOpenAlbum,
  ratings,
  playlists,
  seekThumb,
  queue,
  lyricsOpen,
  queueOpen,
  onToggleLyrics,
  onToggleQueue,
  onExpand
}: Props) {
  const { state, track, audio } = player
  const { currentTime, bufferedEnd } = usePlaybackTime(player.time)
  const stats = useTorrentStats(state.album?.infoHash)
  const progressRef = useRef<HTMLDivElement>(null)

  // `timeupdate` only fires ~4×/s, which makes the bar step. While playing, follow the audio clock every
  // frame and write the position straight to a CSS variable (no React re-render per frame).
  // biome-ignore lint/correctness/useExhaustiveDependencies: play/pause, seeks and track changes restart the loop
  useEffect(() => {
    const element = progressRef.current
    if (!element) return
    let frame = 0
    const paint = () => {
      const total = audio.duration
      const ratio = Number.isFinite(total) && total > 0 ? Math.min(1, audio.currentTime / total) : 0
      element.style.setProperty('--played', `${ratio * 100}%`)
      if (!audio.paused) frame = requestAnimationFrame(paint)
    }
    paint()
    return () => cancelAnimationFrame(frame)
  }, [audio, state.isPlaying, currentTime, state.index])

  if (!track || !state.album) return null

  const { duration } = state
  const pct = (value: number) => (duration > 0 ? `${Math.min(100, (value / duration) * 100)}%` : '0%')
  const hasPrev = state.index > 0 || currentTime > 0 || Boolean(queue?.hasPrev)
  const hasNext = state.index + 1 < state.album.tracks.length || Boolean(queue?.hasNext)
  const picture = seekPicture(seekThumb, state.isPlaying)
  const volumeIcon = state.muted || state.volume === 0 ? 'volumeOff' : state.volume < 0.5 ? 'volumeLow' : 'volume'

  return (
    // A click on the bar's empty space is a mouse shortcut; the expand button is the keyboard way in.
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    // biome-ignore lint/a11y/useKeyWithClickEvents: see above
    <footer
      className="player"
      onClick={event => {
        if (!(event.target as Element).closest('button, a, input, [role="menu"], .progress')) onExpand()
      }}
    >
      <div
        className={`progress${state.isPlaying ? ' is-playing' : ''}`}
        ref={progressRef}
        style={{ '--buffered': pct(bufferedEnd) } as CSSProperties}
      >
        <div className="progress__track">
          <div className="progress__buffered" />
          <div className="progress__played" />
          <div className={`progress__thumb progress__thumb--${seekThumb}`}>
            {picture && <img src={picture} alt="" draggable={false} />}
          </div>
        </div>
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={Math.min(currentTime, duration || 0)}
          onChange={e => player.seek(Number(e.target.value))}
          disabled={!duration}
          aria-label="Seek"
        />
      </div>

      <div className="player__controls">
        <button type="button" className="icon-button" onClick={player.prev} disabled={!hasPrev} aria-label="Previous">
          <Icon name="previous" size={28} />
        </button>
        <button
          type="button"
          className="icon-button player__play"
          onClick={player.toggle}
          aria-label={state.isPlaying ? 'Pause' : 'Play'}
        >
          {state.isBuffering && <span className="spinner spinner--ring" aria-hidden="true" />}
          <Icon name={state.isPlaying ? 'pause' : 'play'} size={40} />
        </button>
        <button type="button" className="icon-button" onClick={player.next} disabled={!hasNext} aria-label="Next">
          <Icon name="next" size={28} />
        </button>
        <span className="player__time">
          {formatTime(currentTime)} / {formatTime(duration)}
        </span>
      </div>

      <div className="player__now">
        <button type="button" className="player__now-cover" onClick={onOpenAlbum} title="Go to album">
          <Cover src={state.album.coverUrl} size={40} />
        </button>
        <span className="player__text">
          <button type="button" className="player__title" onClick={onOpenAlbum} title="Go to album">
            {track.title}
          </button>
          <span className="player__subtitle">
            {track.artist && (
              <>
                <ArtistLink name={track.artist} />
                {' • '}
              </>
            )}
            <span className="player__album">
              {[state.album.title, queue && `from ${queue.label}`].filter(Boolean).join(' • ')}
            </span>
          </span>
        </span>
      </div>

      <div className="player__side">
        <button
          type="button"
          className={`icon-button ${queueOpen ? 'is-on' : ''}`}
          onClick={onToggleQueue}
          aria-pressed={queueOpen}
          aria-label="Queue"
          title="Queue"
        >
          <Icon name="queueMusic" size={20} />
        </button>
        <AddToPlaylist
          playlists={playlists}
          infoHash={state.album.infoHash}
          trackKey={track.key}
          label={`Add ${track.title} to a playlist`}
          size={20}
          className="is-up"
        />
        <RateButtons infoHash={state.album.infoHash} track={track} ratings={ratings} size={20} />

        {stats && (
          <span className="player__swarm" title="Torrent swarm for this album">
            <Icon name="peers" size={16} />
            {plural(stats.numPeers, 'peer')}
            {stats.downloadSpeed > 1024 && <> · {formatSpeed(stats.downloadSpeed)}</>}
          </span>
        )}
        <button
          type="button"
          className={`icon-button ${lyricsOpen ? 'is-on' : ''}`}
          onClick={onToggleLyrics}
          aria-pressed={lyricsOpen}
          aria-label="Lyrics"
          title="Lyrics"
        >
          <Icon name="lyrics" size={20} />
        </button>
        <div className="volume">
          <button
            type="button"
            className="icon-button"
            onClick={player.toggleMute}
            aria-label={state.muted ? 'Unmute' : 'Mute'}
          >
            <Icon name={volumeIcon} />
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={state.muted ? 0 : state.volume}
            onChange={e => player.setVolume(Number(e.target.value))}
            style={{ '--level': `${(state.muted ? 0 : state.volume) * 100}%` } as CSSProperties}
            aria-label="Volume"
          />
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={onExpand}
          aria-label="Open Now Playing"
          title="Now Playing"
        >
          <Icon name="arrowUp" size={20} />
        </button>
      </div>
    </footer>
  )
}
