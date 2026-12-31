import { Icon, type IconName } from '../../../src/renderer/src/components/Icon'
import { plural } from '../../../src/renderer/src/format'
import type { Playlist } from '../../../src/shared/types'

interface Props {
  likedCount: number
  queueCount: number
  playlists: Playlist[]
  onLiked: () => void
  onQueue: () => void
  onSaved: () => void
  onPlaylist: (id: string) => void
}

export function LibraryPage({ likedCount, queueCount, playlists, onLiked, onQueue, onSaved, onPlaylist }: Props) {
  return (
    <div className="page m-library">
      <ul className="m-library__list">
        <LibraryLink icon="thumbUp" name="Liked songs" detail={plural(likedCount, 'song')} onClick={onLiked} />
        <LibraryLink icon="queueMusic" name="Queue" detail={plural(queueCount, 'song')} onClick={onQueue} />
        <LibraryLink icon="library" name="Saved albums" onClick={onSaved} />
      </ul>
      <h2 className="shelf__title">Playlists</h2>
      {playlists.length === 0 ? (
        <p className="m-library__empty">Add a song to a playlist from its album or from Now Playing.</p>
      ) : (
        <ul className="m-library__list">
          {playlists.map(playlist => (
            <LibraryLink
              key={playlist.id}
              icon="queueMusic"
              name={playlist.name}
              detail={plural(playlist.songs.length, 'song')}
              onClick={() => onPlaylist(playlist.id)}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function LibraryLink({
  icon,
  name,
  detail,
  onClick
}: {
  icon: IconName
  name: string
  detail?: string
  onClick: () => void
}) {
  return (
    <li>
      <button type="button" className="m-library__link" onClick={onClick}>
        <span className="m-library__icon">
          <Icon name={icon} size={22} />
        </span>
        <span className="m-library__text">
          <span className="m-library__name">{name}</span>
          {detail && <span className="m-library__detail">{detail}</span>}
        </span>
      </button>
    </li>
  )
}
