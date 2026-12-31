import {
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import type { SongActions, SongTarget } from '../song-actions'
import type { Playlists } from '../usePlaylists'
import { Icon, type IconName } from './Icon'
import './SongActionsMenu.css'

export interface ExtraSongAction {
  label: string
  icon: IconName
  onSelect: () => void
  danger?: boolean
}

export interface SongMenuEntry {
  target: SongTarget
  rating: 1 | -1 | 0
  onPlay: () => void
  extras?: ExtraSongAction[]
}

interface SongMenuState extends SongMenuEntry {
  x: number
  y: number
}

export function useSongContextMenu() {
  const [menu, setMenu] = useState<SongMenuState | null>(null)
  const open = useCallback((event: ReactMouseEvent<HTMLElement>, entry: SongMenuEntry) => {
    event.preventDefault()
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const point =
      event.type === 'contextmenu' || event.button === 2
        ? { x: event.clientX, y: event.clientY }
        : { x: Math.min(rect.right, window.innerWidth - 8), y: rect.bottom }
    setMenu({ ...entry, ...point })
  }, [])
  const openOnRightButton = useCallback(
    (event: ReactMouseEvent<HTMLElement>, entry: SongMenuEntry) => {
      if (event.button === 2) open(event, entry)
    },
    [open]
  )
  const close = useCallback(() => setMenu(null), [])
  return { menu, open, openOnRightButton, close }
}

export function SongActionsMenu({
  menu,
  actions,
  playlists,
  onClose
}: {
  menu: SongMenuState
  actions: SongActions
  playlists: Playlists
  onClose: () => void
}) {
  const [showPlaylists, setShowPlaylists] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()
  const [position, setPosition] = useState({ x: menu.x, y: menu.y })
  const ref = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const margin = 8
    const place = () => {
      const rect = element.getBoundingClientRect()
      setPosition({
        x: Math.max(margin, Math.min(menu.x, window.innerWidth - rect.width - margin)),
        y: Math.max(margin, Math.min(menu.y, window.innerHeight - rect.height - margin))
      })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(element)
    return () => observer.disconnect()
  }, [menu.x, menu.y])

  useEffect(() => {
    const first = showPlaylists
      ? ref.current?.querySelector<HTMLInputElement>('input')
      : ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')
    first?.focus()
  }, [showPlaylists])

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onPointer)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onClose)
    window.addEventListener('scroll', onClose, true)
    return () => {
      window.removeEventListener('mousedown', onPointer)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])

  const choosePlaylist = (id: string) => {
    onClose()
    void actions.addToPlaylist(menu.target, id)
  }

  const createAndAdd = async (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    const result = await playlists.create(trimmed)
    if (result.error) {
      setError(result.error)
      return
    }
    if (result.id) choosePlaylist(result.id)
  }

  const select = (action: () => unknown) => {
    onClose()
    void action()
  }

  return createPortal(
    <div
      ref={ref}
      className="song-actions-menu"
      role="menu"
      aria-label="Song actions"
      style={{ left: position.x, top: position.y }}
      onContextMenu={event => event.preventDefault()}
    >
      {showPlaylists ? (
        <>
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => {
              setError(undefined)
              setShowPlaylists(false)
            }}
          >
            <Icon name="back" size={18} />
            Back
          </button>
          <p className="song-actions-menu__heading">Add to playlist</p>
          {playlists.playlists.map(playlist => (
            <button
              key={playlist.id}
              type="button"
              role="menuitem"
              className="song-actions-menu__item"
              onClick={() => choosePlaylist(playlist.id)}
            >
              <Icon name="queueMusic" size={18} />
              <span>{playlist.name}</span>
            </button>
          ))}
          <form className="song-actions-menu__new" onSubmit={event => void createAndAdd(event)}>
            <input
              value={name}
              onChange={event => {
                setName(event.target.value)
                setError(undefined)
              }}
              placeholder="New playlist…"
              maxLength={100}
              aria-label="New playlist name"
            />
            <button type="submit" className="icon-button" aria-label="Create playlist" disabled={!name.trim()}>
              <Icon name="add" size={18} />
            </button>
          </form>
          {error && <p className="song-actions-menu__error">{error}</p>}
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="song-actions-menu__item" onClick={() => select(menu.onPlay)}>
            <Icon name="play" size={18} />
            Play
          </button>
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => select(() => actions.playNext(menu.target))}
          >
            <Icon name="next" size={18} />
            Play next
          </button>
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => select(() => actions.addToQueue(menu.target))}
          >
            <Icon name="queueMusic" size={18} />
            Add to queue
          </button>
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => setShowPlaylists(true)}
          >
            <Icon name="playlistAdd" size={18} />
            Add to playlist
          </button>
          <span className="song-actions-menu__separator" />
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => select(() => actions.rate(menu.target, menu.rating === 1 ? 0 : 1))}
          >
            <Icon name={menu.rating === 1 ? 'thumbUp' : 'thumbUpOutline'} size={18} />
            {menu.rating === 1 ? 'Remove like' : 'Like'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="song-actions-menu__item"
            onClick={() => select(() => actions.rate(menu.target, menu.rating === -1 ? 0 : -1))}
          >
            <Icon name={menu.rating === -1 ? 'thumbDown' : 'thumbDownOutline'} size={18} />
            {menu.rating === -1 ? 'Remove dislike' : 'Dislike'}
          </button>
          {menu.extras && menu.extras.length > 0 && <span className="song-actions-menu__separator" />}
          {menu.extras?.map(extra => (
            <button
              key={extra.label}
              type="button"
              role="menuitem"
              className={`song-actions-menu__item ${extra.danger ? 'is-danger' : ''}`}
              onClick={() => select(extra.onSelect)}
            >
              <Icon name={extra.icon} size={18} />
              {extra.label}
            </button>
          ))}
        </>
      )}
    </div>,
    document.body
  )
}
