import { formatTime, plural } from '../format'
import type { Queue } from '../queue'
import { Icon } from './Icon'
import './QueuePanel.css'
import './SidePanel.css'

export function QueuePanel({
  queue,
  open,
  onPlay,
  onMove,
  onRemove,
  onClear,
  onClose
}: {
  queue: Queue | null
  open: boolean
  onPlay: (position: number) => void
  onMove: (from: number, to: number) => void
  onRemove: (position: number) => void
  onClear: () => void
  onClose: () => void
}) {
  if (!open) return null
  const items = queue?.items ?? []
  const position = queue?.position ?? -1
  const firstUpcoming = Math.max(0, position + 1)

  return (
    <aside className="side-panel queue-panel" aria-label="Queue">
      <header className="queue-panel__head">
        <span className="queue-panel__heading">
          <h2>Queue</h2>
          <p>{items.length > 0 ? plural(items.length, 'song') : 'Nothing queued'}</p>
        </span>
        {items.length > 0 && (
          <button type="button" className="icon-button" onClick={onClear} aria-label="Clear queue" title="Clear queue">
            <Icon name="delete" size={18} />
          </button>
        )}
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close queue">
          <Icon name="close" size={18} />
        </button>
      </header>

      {items.length === 0 ? (
        <div className="queue-panel__empty">
          <Icon name="queueMusic" size={40} />
          <p>Right-click a song and choose Play next or Add to queue.</p>
        </div>
      ) : (
        <ol className="queue-panel__list">
          {items.map((song, index) => {
            const isCurrent = index === position
            return (
              <li
                // Queue entries may repeat; their position identifies each occurrence in this transient list.
                // biome-ignore lint/suspicious/noArrayIndexKey: duplicate songs are valid queue entries
                key={index}
                className={`${isCurrent ? 'is-current' : ''} ${index < position ? 'is-past' : ''}`}
              >
                <button type="button" className="queue-panel__play" onClick={() => onPlay(index)}>
                  <span className="queue-panel__index">
                    {isCurrent ? <Icon name="nowPlaying" size={17} /> : index + 1}
                  </span>
                  <span className="queue-panel__text">
                    <span className="queue-panel__title">{song.title}</span>
                    <span className="queue-panel__sub">
                      {[song.artist, song.album].filter(Boolean).join(' · ')}
                      {song.duration ? ` · ${formatTime(song.duration)}` : ''}
                    </span>
                  </span>
                </button>
                <span className="queue-panel__actions">
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => onMove(index, index - 1)}
                    disabled={index <= firstUpcoming}
                    aria-label={`Move ${song.title} up`}
                  >
                    <Icon name="arrowUp" size={18} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => onMove(index, index + 1)}
                    disabled={index < firstUpcoming || index === items.length - 1}
                    aria-label={`Move ${song.title} down`}
                  >
                    <Icon name="arrowDown" size={18} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    onClick={() => onRemove(index)}
                    disabled={isCurrent}
                    aria-label={`Remove ${song.title} from queue`}
                  >
                    <Icon name="close" size={17} />
                  </button>
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </aside>
  )
}
