import { type CSSProperties, type PointerEvent, useRef, useState } from 'react'
import { formatTime } from '../format'
import { usePlaybackTime } from '../playbackTime'
import { type Queue, queueEdges } from '../queue'
import { swipeAction } from '../swipe'
import './NowPlaying.css'
import type { Appearance } from '../theme/appearance'
import { useCoverTint } from '../useCoverTint'
import type { Player } from '../usePlayer'
import type { Playlists } from '../usePlaylists'
import type { Ratings } from '../useRatings'
import { AddToPlaylist } from './AddToPlaylist'
import { Cover } from './Cover'
import { Icon } from './Icon'
import { LyricsPanel } from './LyricsPanel'
import { Marquee } from './Marquee'
import { QueuePanel } from './QueuePanel'
import { RateButtons } from './RateButtons'
import { seekPicture } from './seekThumbs'

interface Props {
  player: Player
  ratings: Ratings
  playlists: Playlists
  mode: Appearance['mode']
  seekThumb: Appearance['seekThumb']
  /** Set while a playlist (or the liked list) plays across albums: previous/next step through it too. */
  queue: Queue | null
  /** A window rather than a phone: the poster is a card, and lyrics open beside it instead of in its place. */
  wide?: boolean
  onOpenAlbum: () => void
  /** Held by the shell, so lyrics left open stay open after the screen closes and comes back. */
  lyricsOpen: boolean
  queueOpen: boolean
  onToggleLyrics: () => void
  onToggleQueue: () => void
  onPlayQueueAt: (position: number) => void
  onMoveQueueItem: (from: number, to: number) => void
  onRemoveQueueItem: (position: number) => void
  onClearQueue: () => void
  onClose: () => void
}

export function NowPlaying({
  player,
  ratings,
  playlists,
  mode,
  seekThumb,
  queue,
  wide = false,
  onOpenAlbum,
  lyricsOpen,
  queueOpen,
  onToggleLyrics,
  onToggleQueue,
  onPlayQueueAt,
  onMoveQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onClose
}: Props) {
  const { state, track } = player
  const { currentTime, bufferedEnd } = usePlaybackTime(player.time)
  const tint = useCoverTint(state.album?.coverUrl, mode, true)
  // Swiping the cover sideways: it follows the finger, then plays the next or previous song or springs back.
  const [dragX, setDragX] = useState(0)
  const drag = useRef<{ id: number; x: number; y: number; sideways: boolean | null } | null>(null)
  if (!track || !state.album) return null

  const { duration } = state
  const pct = (value: number) => (duration > 0 ? `${Math.min(100, (value / duration) * 100)}%` : '0%')
  const edges = queue ? queueEdges(queue) : undefined
  const hasPrev = state.index > 0 || currentTime > 0 || Boolean(edges?.hasPrev)
  const hasNext = state.index + 1 < state.album.tracks.length || Boolean(edges?.hasNext)
  const picture = seekPicture(seekThumb, state.isPlaying)
  const sidePanelOpen = lyricsOpen || queueOpen

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, sideways: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    const dx = event.clientX - d.x
    const dy = event.clientY - d.y
    // The first few pixels decide whether this is a sideways swipe at all.
    if (d.sideways === null && Math.max(Math.abs(dx), Math.abs(dy)) > 8) d.sideways = Math.abs(dx) > Math.abs(dy)
    if (d.sideways) setDragX(dx)
  }
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.id !== event.pointerId) return
    drag.current = null
    if (d.sideways) {
      const action = swipeAction(event.clientX - d.x, event.currentTarget.clientWidth, { hasNext, hasPrev })
      if (action === 'next') player.next()
      else if (action === 'prev') player.prev()
    }
    setDragX(0)
  }

  return (
    <div
      className={`now-playing ${wide ? 'now-playing--wide' : ''} ${tint ? 'has-tint' : ''} ${state.isPlaying ? '' : 'is-paused'} ${sidePanelOpen ? 'has-side-panel' : ''}`}
      style={tint ? ({ '--now-playing-from': tint.from, '--now-playing-to': tint.to } as CSSProperties) : undefined}
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
    >
      {state.album.coverUrl && (
        // A new key fades the backdrop in again when the cover changes.
        <div key={state.album.coverUrl} className="now-playing__backdrop" aria-hidden="true">
          <img src={state.album.coverUrl} alt="" draggable={false} />
          <img src={state.album.coverUrl} alt="" draggable={false} />
        </div>
      )}
      <header className="now-playing__head">
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close Now Playing">
          <Icon name="arrowDown" size={26} />
        </button>
        <button type="button" className="now-playing__album" onClick={onOpenAlbum}>
          {state.album.title}
        </button>
        {/* Balances the close button so the album name stays centred. */}
        <span className="now-playing__balance" aria-hidden="true" />
      </header>

      <div className="now-playing__body">
        <div className="now-playing__main">
          <div className="now-playing__stage">
            {sidePanelOpen && !wide ? (
              lyricsOpen ? (
                <LyricsPanel player={player} open />
              ) : (
                <QueuePanel
                  queue={queue}
                  open
                  onPlay={onPlayQueueAt}
                  onMove={onMoveQueueItem}
                  onRemove={onRemoveQueueItem}
                  onClear={onClearQueue}
                  onClose={onToggleQueue}
                />
              )
            ) : (
              <div
                className={`now-playing__swipe ${dragX !== 0 ? 'is-dragging' : ''}`}
                style={{ '--drag-x': `${dragX}px` } as CSSProperties}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
              >
                <Cover src={state.album.coverUrl} className="now-playing__cover" />
                {!wide && state.album.coverUrl && (
                  // The cover's own colours, flipped and blurred, hanging from its bottom edge (as BitChord does).
                  <div className="now-playing__mesh" aria-hidden="true">
                    <img src={state.album.coverUrl} alt="" draggable={false} />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="now-playing__info">
            <div className="now-playing__text">
              <Marquee as="h2" className="now-playing__title" text={track.title} />
              <Marquee as="p" className="now-playing__artist" text={track.artist ?? state.album.artist ?? ''} />
            </div>
          </div>

          <div className="now-playing__actions">
            <RateButtons infoHash={state.album.infoHash} track={track} ratings={ratings} size={22} />
            <button
              type="button"
              className={`icon-button ${queueOpen ? 'is-on' : ''}`}
              onClick={onToggleQueue}
              aria-pressed={queueOpen}
              aria-label="Queue"
            >
              <Icon name="queueMusic" size={22} />
            </button>
            <AddToPlaylist
              playlists={playlists}
              infoHash={state.album.infoHash}
              trackKey={track.key}
              label={`Add ${track.title} to a playlist`}
              size={22}
              className="is-up"
            />
            <button
              type="button"
              className={`icon-button ${lyricsOpen ? 'is-on' : ''}`}
              onClick={onToggleLyrics}
              aria-pressed={lyricsOpen}
              aria-label="Lyrics"
            >
              <Icon name="lyrics" size={22} />
            </button>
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
            <button
              type="button"
              className="icon-button"
              onClick={player.prev}
              disabled={!hasPrev}
              aria-label="Previous"
            >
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
        {sidePanelOpen && wide && (
          <div className="now-playing__side">
            {lyricsOpen ? (
              <LyricsPanel player={player} open />
            ) : (
              <QueuePanel
                queue={queue}
                open
                onPlay={onPlayQueueAt}
                onMove={onMoveQueueItem}
                onRemove={onRemoveQueueItem}
                onClear={onClearQueue}
                onClose={onToggleQueue}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
