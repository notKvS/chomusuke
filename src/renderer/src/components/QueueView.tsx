import type { SongRef } from '../../../shared/types'
import { formatTime, plural } from '../format'
import type { Queue } from '../queue'
import type { SongActions, SongTarget } from '../song-actions'
import type { Playlists } from '../usePlaylists'
import type { Ratings } from '../useRatings'
import { Icon } from './Icon'
import { SongActionsMenu, useSongContextMenu } from './SongActionsMenu'
import './LikedView.css'
import './PlaylistView.css'
import './QueueView.css'

function queueItemKey(items: SongRef[], index: number): string {
  const id = items[index].id
  let occurrence = 0
  for (let item = 0; item <= index; item++) if (items[item].id === id) occurrence++
  return `${id}:${occurrence}`
}

export function QueueView({
  queue,
  ratings,
  playlists,
  songActions,
  onPlay,
  onMove,
  onRemove,
  onClear
}: {
  queue: Queue | null
  ratings: Ratings
  playlists: Playlists
  songActions: SongActions
  onPlay: (position: number) => void
  onMove: (from: number, to: number) => void
  onRemove: (position: number) => void
  onClear: () => void
}) {
  const songMenu = useSongContextMenu()
  const items = queue?.items ?? []
  const position = queue?.position ?? -1
  const firstUpcoming = Math.max(0, position + 1)

  return (
    <div className="page queue-view">
      <header className="queue-view__head">
        <span className="queue-view__art">
          <Icon name="queueMusic" size={48} />
        </span>
        <span>
          <h1 className="search__title">Queue</h1>
          <p className="sources__lead">
            {items.length === 0
              ? 'Build a queue from any song’s menu.'
              : `${plural(items.length, 'song')}${queue?.label !== 'Queue' ? ` • ${queue?.label}` : ''}`}
          </p>
        </span>
      </header>

      {items.length === 0 ? (
        <div className="queue-view__empty">
          <Icon name="queueMusic" size={56} />
          <p>Right-click a song, or use its more-actions button, then choose Play next or Add to queue.</p>
        </div>
      ) : (
        <>
          <div className="queue-view__toolbar">
            {position < 0 && (
              <button type="button" className="solid-button" onClick={() => onPlay(0)}>
                <Icon name="play" size={18} /> Play queue
              </button>
            )}
            <button type="button" className="ghost-button" onClick={onClear}>
              <Icon name="close" size={18} /> Clear queue
            </button>
          </div>
          <ol className="liked__list">
            {items.map((song, index) => {
              const target: SongTarget = { kind: 'known', song }
              const isCurrent = index === position
              const menuEntry = {
                target,
                rating: ratings.ratingOf(song.infoHash, song).rating,
                onPlay: () => onPlay(index),
                extras: isCurrent
                  ? undefined
                  : [
                      {
                        label: 'Remove from queue',
                        icon: 'delete' as const,
                        danger: true,
                        onSelect: () => onRemove(index)
                      }
                    ]
              }
              return (
                <li
                  key={queueItemKey(items, index)}
                  className={`liked-song queue-song ${isCurrent ? 'is-current' : ''} ${index < position ? 'is-past' : ''}`}
                  onMouseDown={event => songMenu.openOnRightButton(event, menuEntry)}
                  onContextMenu={event => songMenu.open(event, menuEntry)}
                >
                  <button
                    type="button"
                    className="liked-song__play"
                    onClick={() => onPlay(index)}
                    title={`Play ${song.title}`}
                  >
                    <span className="playlist__index">
                      {isCurrent ? <Icon name="nowPlaying" size={18} /> : index + 1}
                    </span>
                    <span className="liked-song__text">
                      <span className="liked-song__title">{song.title}</span>
                      <span className="liked-song__sub">{[song.artist, song.album].filter(Boolean).join(' · ')}</span>
                    </span>
                  </button>
                  <span className="liked-song__duration">{song.duration ? formatTime(song.duration) : ''}</span>
                  <span className="playlist__order queue-song__direct-action">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${song.title} up`}
                      disabled={index <= firstUpcoming}
                      onClick={() => onMove(index, index - 1)}
                    >
                      <Icon name="arrowUp" size={20} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${song.title} down`}
                      disabled={index < firstUpcoming || index === items.length - 1}
                      onClick={() => onMove(index, index + 1)}
                    >
                      <Icon name="arrowDown" size={20} />
                    </button>
                  </span>
                  <button
                    type="button"
                    className="icon-button queue-song__direct-action"
                    aria-label={`Remove ${song.title} from the queue`}
                    disabled={isCurrent}
                    onClick={() => onRemove(index)}
                  >
                    <Icon name="close" size={18} />
                  </button>
                  <button
                    type="button"
                    className="icon-button song-menu-trigger"
                    aria-label={`More actions for ${song.title}`}
                    onClick={event => songMenu.open(event, menuEntry)}
                  >
                    <Icon name="more" size={18} />
                  </button>
                </li>
              )
            })}
          </ol>
        </>
      )}
      {songMenu.menu && (
        <SongActionsMenu menu={songMenu.menu} actions={songActions} playlists={playlists} onClose={songMenu.close} />
      )}
    </div>
  )
}
