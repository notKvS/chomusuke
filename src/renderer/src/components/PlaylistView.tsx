import { type FormEvent, useState } from 'react'
import type { Playlist } from '../../../shared/types'
import { formatTime, plural } from '../format'
import type { SongActions, SongTarget } from '../song-actions'
import type { Playlists } from '../usePlaylists'
import type { Ratings } from '../useRatings'
import { Icon } from './Icon'
import { Sticker } from './mascot/Sticker'
import { SongActionsMenu, useSongContextMenu } from './SongActionsMenu'
import './AlbumView.css'
import './LikedView.css'
import './PlaylistView.css'

export function PlaylistView({
  playlist,
  playlists,
  currentSongId,
  onPlay,
  onDeleted,
  ratings,
  songActions
}: {
  playlist: Playlist
  playlists: Playlists
  currentSongId: string | null
  onPlay: (index: number, shuffle?: boolean) => void
  onDeleted: () => void
  ratings: Ratings
  songActions: SongActions
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(playlist.name)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const total = playlist.songs.reduce((sum, song) => sum + (song.duration ?? 0), 0)
  const empty = playlist.songs.length === 0
  const songMenu = useSongContextMenu()

  const rename = async (event: FormEvent) => {
    event.preventDefault()
    if (name.trim()) await playlists.rename(playlist.id, name)
    setEditing(false)
  }

  return (
    <div className="page playlist">
      <header className="playlist__header">
        <span className="playlist__art">
          <Icon name="queueMusic" size={72} />
        </span>
        <div className="playlist__meta">
          <p className="shelf__eyebrow">Playlist</p>
          {editing ? (
            <form className="playlist__rename" onSubmit={rename}>
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                maxLength={100}
                aria-label="Playlist name"
                // biome-ignore lint/a11y/noAutofocus: the field appears because the user asked to rename
                autoFocus
                onBlur={() => setEditing(false)}
              />
            </form>
          ) : (
            <h1 className="album__title">
              {playlist.name}
              <button
                type="button"
                className="icon-button playlist__edit"
                aria-label="Rename playlist"
                onClick={() => {
                  setName(playlist.name)
                  setEditing(true)
                }}
              >
                <Icon name="edit" size={20} />
              </button>
            </h1>
          )}
          <p className="album__details">
            {plural(playlist.songs.length, 'song')}
            {total > 0 && <> • {formatTime(total)}</>}
          </p>
          <div className="album__actions">
            <button
              type="button"
              className="big-play"
              onClick={() => onPlay(0)}
              disabled={empty}
              aria-label="Play playlist"
            >
              <Icon name="play" size={32} />
            </button>
            <button type="button" className="ghost-button" onClick={() => onPlay(0, true)} disabled={empty}>
              <Icon name="shuffle" size={18} /> Shuffle
            </button>
            {confirmDelete ? (
              <>
                <button
                  type="button"
                  className="solid-button"
                  onClick={async () => {
                    await playlists.remove(playlist.id)
                    onDeleted()
                  }}
                >
                  Delete “{playlist.name}”
                </button>
                <button type="button" className="ghost-button" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" className="ghost-button" onClick={() => setConfirmDelete(true)}>
                <Icon name="delete" size={18} /> Delete
              </button>
            )}
          </div>
        </div>
      </header>

      {empty ? (
        <div className="library__empty">
          <Sticker scene="playlist-empty" size={150}>
            <p>
              Use the <Icon name="playlistAdd" size={16} /> button on any track, in the player or on the Liked songs
              page to add music from any source.
            </p>
          </Sticker>
        </div>
      ) : (
        <ol className="liked__list">
          {playlist.songs.map((song, index) => {
            const target: SongTarget = { kind: 'known', song }
            const menuEntry = {
              target,
              rating: ratings.ratingOf(song.infoHash, song).rating,
              onPlay: () => onPlay(index),
              extras: [
                {
                  label: 'Remove from playlist',
                  icon: 'delete' as const,
                  danger: true,
                  onSelect: () => void playlists.removeSong(playlist.id, song.id)
                }
              ]
            }
            return (
              <li
                key={song.id}
                className={`liked-song ${song.id === currentSongId ? 'is-current' : ''}`}
                onMouseDown={event => songMenu.openOnRightButton(event, menuEntry)}
                onContextMenu={event => songMenu.open(event, menuEntry)}
              >
                <button
                  type="button"
                  className="liked-song__play"
                  onClick={() => onPlay(index)}
                  title={`Play ${song.title}`}
                >
                  <span className="playlist__index">{index + 1}</span>
                  <span className="liked-song__text">
                    <span className="liked-song__title">{song.title}</span>
                    <span className="liked-song__sub">{[song.artist, song.album].filter(Boolean).join(' · ')}</span>
                  </span>
                </button>
                <span className="liked-song__duration">{song.duration ? formatTime(song.duration) : ''}</span>
                <span className="playlist__order playlist__direct-action">
                  <button
                    type="button"
                    className="icon-button playlist__direct-action"
                    aria-label={`Move ${song.title} up`}
                    disabled={index === 0}
                    onClick={() => void playlists.move(playlist.id, index, index - 1)}
                  >
                    <Icon name="arrowUp" size={20} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Move ${song.title} down`}
                    disabled={index === playlist.songs.length - 1}
                    onClick={() => void playlists.move(playlist.id, index, index + 1)}
                  >
                    <Icon name="arrowDown" size={20} />
                  </button>
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove ${song.title} from the playlist`}
                  title="Remove from playlist"
                  onClick={() => void playlists.removeSong(playlist.id, song.id)}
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
      )}
      {songMenu.menu && (
        <SongActionsMenu menu={songMenu.menu} actions={songActions} playlists={playlists} onClose={songMenu.close} />
      )}
    </div>
  )
}
