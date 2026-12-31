import { useCallback, useEffect, useRef, useState } from 'react'
import type { Album, LoadResult, RecentAlbum, SearchAlbum } from '../../shared/types'
import { ellipsize } from './format'
import type { Overlay } from './navigation'
import { openFirst } from './open-first'
import { isSingleSong, isSong } from './songs'
import type { Navigation } from './useNavigation'

export type Autoplay = boolean | { key: string }

/** Albums loaded this session, newest first (the sidebar list and Home's "Listen again"). */
export function useLoadedAlbums() {
  const [albums, setAlbums] = useState<Album[]>([])
  const albumsRef = useRef(albums)

  useEffect(() => {
    albumsRef.current = albums
  }, [albums])

  /** Adds an album to the list (no-op if it's already there), and to the "Listen again" kept across restarts. */
  const addAlbum = useCallback((album: Album) => {
    setAlbums(prev => (prev.some(a => a.infoHash === album.infoHash) ? prev : [album, ...prev]))
    const first = album.tracks[0]
    if (first) {
      const info = { title: album.title, artist: album.artist, coverUrl: album.coverUrl, single: isSingleSong(album) }
      void window.chomusuke.rememberAlbum(album.infoHash, first.key, info).catch(() => {})
    }
  }, [])

  /** The loaded album with this info hash; reads the latest list, so callbacks using it needn't change with it. */
  const findAlbum = useCallback(
    (infoHash: string | undefined) => albumsRef.current.find(a => a.infoHash === infoHash),
    []
  )

  return { albums, setAlbums, addAlbum, findAlbum }
}

export type LoadedAlbums = ReturnType<typeof useLoadedAlbums>

/**
 * The ways to open an album: a link, a search result, a library album or a .torrent file. While a load runs, a
 * loading overlay covers the page (an error overlay with retry if it fails). Albums are remembered by the link or
 * search-result id they came from, so reopening one is instant.
 */
export function useAlbumLoader({
  loaded,
  nav,
  play,
  setToast
}: {
  loaded: LoadedAlbums
  nav: Pick<Navigation, 'navigate' | 'setOverlay' | 'beginLoad'>
  play: (album: Album, index: number) => void
  setToast: (message: string | null) => void
}) {
  const { setAlbums, addAlbum, findAlbum } = loaded
  const { navigate, setOverlay, beginLoad } = nav
  const sourceToHash = useRef(new Map<string, string>())
  /** For chart songs: the track the song turned out to be, by search-result id. */
  const startKeys = useRef(new Map<string, string>())
  /** Bumped by every play asked for, so a song still loading doesn't take over from a later choice. */
  const playRequest = useRef(0)

  const showAlbum = useCallback(
    (album: Album, autoplay: Autoplay) => {
      if (autoplay !== false) playRequest.current += 1
      addAlbum(album)
      navigate({ kind: 'album', infoHash: album.infoHash })
      if (autoplay === true) play(album, 0)
      if (typeof autoplay === 'object') {
        const index = album.tracks.findIndex(t => t.key === autoplay.key)
        if (index >= 0) play(album, index)
        else setToast("That song isn't among this album's playable tracks — here's the rest of the album.")
      }
    },
    [addAlbum, navigate, play, setToast]
  )

  const runLoad = useCallback(
    async (
      load: () => Promise<LoadResult | null>,
      placeholder: Omit<Extract<Overlay, { kind: 'loading' }>, 'kind'>,
      onLoaded: (album: Album, startKey?: string) => void,
      retry: () => void
    ) => {
      const isCurrent = beginLoad()
      setOverlay({ kind: 'loading', ...placeholder })
      const result = await load()
      if (!isCurrent()) return // a newer request or a navigation superseded this one
      if (!result) setOverlay(null)
      else if (result.ok) onLoaded(result.album, result.startKey)
      else setOverlay({ kind: 'error', message: result.error, retry })
    },
    [beginLoad, setOverlay]
  )

  /** Shows the album already loaded from `source`; true if there was one. */
  const showKnown = useCallback(
    (source: string, autoplay: Autoplay): boolean => {
      const known = findAlbum(sourceToHash.current.get(source))
      if (known) showAlbum(known, autoplay)
      return known !== undefined
    },
    [showAlbum, findAlbum]
  )

  /** Remembers where a loaded album came from and shows it with the curated artwork, if any. */
  const showLoaded = useCallback(
    (source: string, album: Album, artwork: string | undefined, autoplay: Autoplay) => {
      sourceToHash.current.set(source, album.infoHash)
      // Curated artwork is served over plain https and is more reliable than an image inside the torrent.
      const withArt = { ...album, coverUrl: artwork ?? album.coverUrl }
      setAlbums(prev => prev.map(a => (a.infoHash === album.infoHash ? withArt : a)))
      showAlbum(withArt, autoplay)
    },
    [setAlbums, showAlbum]
  )

  const loadSource = useCallback(
    (source: string) => {
      if (showKnown(source, false)) return
      void runLoad(
        () => window.chomusuke.loadSource(source),
        {},
        album => showLoaded(source, album, undefined, false),
        () => loadSource(source)
      )
    },
    [runLoad, showKnown, showLoaded]
  )

  /**
   * Plays one song of an album where the listener is: the track `key`, or the first. The album stays one click
   * away, from the player. Without that track the album page opens instead.
   */
  const playTrack = useCallback(
    (album: Album, key: string | undefined) => {
      const track = key === undefined ? album.tracks[0] : album.tracks.find(t => t.key === key)
      if (!track) return showAlbum(album, { key: key ?? '' })
      addAlbum(album)
      play({ ...album, tracks: [track] }, 0)
    },
    [addAlbum, play, showAlbum]
  )

  /**
   * Plays a song with no album page: a song result, a chart song (the track it turned out to be, wherever it is in
   * the torrent found for it), or a song inside an album's torrent (`key`). A chart song that couldn't be spotted
   * in what was found has an empty key, which matches no track: its album opens instead of playing track 1.
   */
  const playSongResult = useCallback(
    (album: SearchAlbum, key?: string) => {
      const request = ++playRequest.current
      const wanted = () => key ?? (album.chart === 'song' ? (startKeys.current.get(album.id) ?? '') : undefined)
      const known = findAlbum(sourceToHash.current.get(album.id))
      if (known) return playTrack(known, wanted())
      // Short enough for the toast to stay on one line on a phone.
      const title = ellipsize(album.title, 28)
      setToast(album.chart ? `Finding “${title}”…` : `Loading “${title}”…`)
      void openFirst(
        [album.id, ...(album.alsoOn ?? [])],
        id => window.chomusuke.openResult(id),
        () => request === playRequest.current
      ).then(result => {
        if (request !== playRequest.current) return
        if (!result.ok) return setToast(result.error)
        if (result.startKey) startKeys.current.set(album.id, result.startKey)
        sourceToHash.current.set(album.id, result.album.infoHash)
        setToast(result.notice ?? null)
        playTrack({ ...result.album, coverUrl: album.artwork ?? result.album.coverUrl }, wanted())
      })
    },
    [findAlbum, playTrack, setToast]
  )

  const openSearchAlbum = useCallback(
    (album: SearchAlbum, autoplay: Autoplay) => {
      if (isSong(album)) return playSongResult(album)
      if (showKnown(album.id, autoplay)) return
      void runLoad(
        () => window.chomusuke.openResult(album.id),
        { title: album.title, artist: album.artist, artwork: album.artwork, finding: album.chart !== undefined },
        loaded => showLoaded(album.id, loaded, album.artwork, autoplay),
        () => openSearchAlbum(album, autoplay)
      )
    },
    [runLoad, showKnown, showLoaded, playSongResult]
  )

  const openFile = useCallback(() => {
    void runLoad(
      () => window.chomusuke.openTorrentFile(),
      {},
      album => showAlbum(album, false),
      openFile
    )
  }, [runLoad, showAlbum])

  const openLibraryAlbum = useCallback(
    (infoHash: string) => {
      const loaded = findAlbum(infoHash)
      if (loaded) return showAlbum(loaded, false)
      void runLoad(
        () => window.chomusuke.openLibraryAlbum(infoHash),
        {},
        album => showAlbum(album, false),
        () => openLibraryAlbum(infoHash)
      )
    },
    [runLoad, showAlbum, findAlbum]
  )

  /** Shows an album loaded this session; does nothing for any other. */
  const openAlbum = useCallback(
    (infoHash: string, autoplay = false) => {
      const album = findAlbum(infoHash)
      if (album) showAlbum(album, autoplay)
    },
    [showAlbum, findAlbum]
  )

  /** An album loaded this session: a single song plays where the listener is, an album opens its page. */
  const openLoadedAlbum = useCallback(
    (infoHash: string, autoplay = false) => {
      const album = findAlbum(infoHash)
      if (!album) return
      if (isSingleSong(album)) {
        playRequest.current += 1
        playTrack(album, undefined)
      } else showAlbum(album, autoplay)
    },
    [findAlbum, playTrack, showAlbum]
  )

  /** A "Listen again" album from an earlier run: reopened from where it was saved; a single song just plays. */
  const openRecent = useCallback(
    (recent: RecentAlbum, autoplay: boolean) => {
      if (findAlbum(recent.song.infoHash)) return openLoadedAlbum(recent.song.infoHash, autoplay)
      const withArt = (album: Album) => ({ ...album, coverUrl: recent.coverUrl ?? album.coverUrl })
      if (!recent.single) {
        void runLoad(
          () => window.chomusuke.openSong(recent.song),
          { title: recent.title, artist: recent.artist, artwork: recent.coverUrl },
          album => showAlbum(withArt(album), autoplay),
          () => openRecent(recent, autoplay)
        )
        return
      }
      const request = ++playRequest.current
      setToast(`Loading “${ellipsize(recent.title, 28)}”…`)
      void window.chomusuke.openSong(recent.song).then(result => {
        if (request !== playRequest.current) return
        if (!result.ok) return setToast(result.error)
        setToast(result.notice ?? null)
        playTrack(withArt(result.album), result.startKey ?? recent.song.key)
      })
    },
    [findAlbum, openLoadedAlbum, runLoad, showAlbum, playTrack, setToast]
  )

  /** The info hash of the album loaded from a link or search result, if it has been. */
  const hashFor = useCallback((source: string) => sourceToHash.current.get(source), [])

  return {
    loadSource,
    openSearchAlbum,
    playSongResult,
    openFile,
    openLibraryAlbum,
    openAlbum,
    openLoadedAlbum,
    openRecent,
    hashFor
  }
}
