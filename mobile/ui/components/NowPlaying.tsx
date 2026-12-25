import { type CSSProperties, useState } from 'react'
import { AddToPlaylist } from '../../../src/renderer/src/components/AddToPlaylist'
import { Cover } from '../../../src/renderer/src/components/Cover'
import { Icon } from '../../../src/renderer/src/components/Icon'
import { LyricsPanel } from '../../../src/renderer/src/components/LyricsPanel'
import { RateButtons } from '../../../src/renderer/src/components/RateButtons'
import { seekPicture } from '../../../src/renderer/src/components/seekThumbs'
import { formatTime } from '../../../src/renderer/src/format'
import { usePlaybackTime } from '../../../src/renderer/src/playbackTime'
import type { Appearance } from '../../../src/renderer/src/theme/appearance'
import type { Player } from '../../../src/renderer/src/usePlayer'
import type { Playlists } from '../../../src/renderer/src/usePlaylists'
import type { Ratings } from '../../../src/renderer/src/useRatings'

interface Props {
  player: Player
  ratings: Ratings
  playlists: Playlists
  mode: Appearance['mode']
  seekThumb: Appearance['seekThumb']
  /** Set while a playlist (or the liked list) plays across albums: previous/next step through it too. */
  queue?: { hasNext: boolean; hasPrev: boolean }
  onOpenAlbum: () => void
  onClose: () => void
}

export function NowPlaying({ player, ratings, playlists, mode, seekThumb, queue, onOpenAlbum, onClose }: Props) {
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const { state, track } = player
  const { currentTime, bufferedEnd } = usePlaybackTime(player.time)
  if (!track || !state.album) return null

  const { duration } = state
  const pct = (value: number) => (duration > 0 ? `${Math.min(100, (value / duration) * 100)}%` : '0%')
  const hasPrev = state.index > 0 || currentTime > 0 || Boolean(queue?.hasPrev)
  const hasNext = state.index + 1 < state.album.tracks.length || Boolean(queue?.hasNext)
  const picture = seekPicture(seekThumb, state.isPlaying)

  return (
    <div className="now-playing" role="dialog" aria-modal="true" aria-label="Now playing">
      <header className="now-playing__head">
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close Now Playing">
          <Icon name="arrowDown" size={26} />
        </button>
        <button type="button" className="now-playing__album" onClick={onOpenAlbum}>
          {state.album.title}
        </button>
        <button
          type="button"
          className={`icon-button ${lyricsOpen ? 'is-on' : ''}`}
          onClick={() => setLyricsOpen(open => !open)}
          aria-pressed={lyricsOpen}
          aria-label="Lyrics"
        >
          <Icon name="lyrics" size={22} />
        </button>
      </header>

      <div className="now-playing__stage">
        {lyricsOpen ? (
          <LyricsPanel player={player} open mode={mode} />
        ) : (
          <Cover src={state.album.coverUrl} className="now-playing__cover" />
        )}
      </div>

      <div className="now-playing__info">
        <div className="now-playing__text">
          <h2 className="now-playing__title">{track.title}</h2>
          <p className="now-playing__artist">{track.artist ?? state.album.artist ?? ''}</p>
        </div>
        <RateButtons infoHash={state.album.infoHash} track={track} ratings={ratings} size={22} />
        <AddToPlaylist
          playlists={playlists}
          infoHash={state.album.infoHash}
          trackKey={track.key}
          label={`Add ${track.title} to a playlist`}
          size={22}
          className="is-up"
        />
      </div>

      <div
        className={`now-playing__seek${picture ? ' has-picture' : ''}${state.isPlaying ? ' is-playing' : ''}`}
        style={{ '--played': pct(currentTime), '--buffered': pct(bufferedEnd) } as CSSProperties}
      >
        <div className="now-playing__bar">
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
          {picture && <img className="now-playing__thumb" src={picture} alt="" draggable={false} />}
        </div>
        <div className="now-playing__times">
          <span>{formatTime(currentTime)}</span>
          <span>{formatTime(duration)}</span>
        </div>
      </div>

      <div className="now-playing__controls">
        <button type="button" className="icon-button" onClick={player.prev} disabled={!hasPrev} aria-label="Previous">
          <Icon name="previous" size={32} />
        </button>
        <button
          type="button"
          className="icon-button now-playing__play"
          onClick={player.toggle}
          aria-label={state.isPlaying ? 'Pause' : 'Play'}
        >
          {state.isBuffering && <span className="spinner spinner--ring" aria-hidden="true" />}
          <Icon name={state.isPlaying ? 'pause' : 'play'} size={36} />
        </button>
        <button type="button" className="icon-button" onClick={player.next} disabled={!hasNext} aria-label="Next">
          <Icon name="next" size={32} />
        </button>
      </div>
    </div>
  )
}
