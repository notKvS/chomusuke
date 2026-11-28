import { onBackButtonPress } from '@tauri-apps/api/app'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArtistSearchContext } from '../../src/renderer/src/components/ArtistLink'
import { Icon } from '../../src/renderer/src/components/Icon'
import type { SettingsSection, View } from '../../src/renderer/src/navigation'
import { PageContent } from '../../src/renderer/src/PageContent'
import { queueEdges } from '../../src/renderer/src/queue'
import { looksLikeSource } from '../../src/renderer/src/source'
import { useAppearance } from '../../src/renderer/src/theme/useAppearance'
import { useAlbumLoader, useLoadedAlbums } from '../../src/renderer/src/useAlbumLoader'
import { useNavigation } from '../../src/renderer/src/useNavigation'
import { useNowPlaying } from '../../src/renderer/src/useNowPlaying'
import { usePlayer } from '../../src/renderer/src/usePlayer'
import { usePlayHistory } from '../../src/renderer/src/usePlayHistory'
import { usePlaylists } from '../../src/renderer/src/usePlaylists'
import { useQueue } from '../../src/renderer/src/useQueue'
import { useRadio } from '../../src/renderer/src/useRadio'
import { useRatings } from '../../src/renderer/src/useRatings'
import { useSearches } from '../../src/renderer/src/useSearches'
import { useToast } from '../../src/renderer/src/useToast'
import type { SearchSong, Track } from '../../src/shared/types'
import { LibraryPage } from './components/LibraryPage.tsx'
import { MiniPlayer } from './components/MiniPlayer.tsx'
import { MobileTopBar } from './components/MobileTopBar.tsx'
import { NowPlaying } from './components/NowPlaying.tsx'
import { type Tab, TabBar } from './components/TabBar.tsx'
import { createNativeAudio } from './native-audio-tauri.ts'
import './mobile.css'

/** The tab a page belongs to; search results, albums and overlays belong to none. */
function tabOf(view: View): Tab | undefined {
  switch (view.kind) {
    case 'home':
    case 'explore':
    case 'library':
      return view.kind
    case 'liked':
    case 'saved':
    case 'playlist':
    case 'settings':
      return 'library'
  }
}

const TAB_TITLES: Record<Tab, string> = { home: 'Home', explore: 'Explore', library: 'Library' }

/**
 * The phone shell: the same hooks as the desktop `App`, laid out as a top bar with search, the page, a mini player and
 * bottom tabs. The mini player opens Now Playing full screen.
 */
export function MobileApp() {
  const [toast, setToast] = useToast()
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const looks = useAppearance()
  const ratings = useRatings()
  const { ratingOf } = ratings
  // Disliked songs are skipped when an album plays on (the track id starts with its torrent's info hash).
  const isDisliked = useCallback((track: Track) => ratingOf(track.id.slice(0, 40), track).rating === -1, [ratingOf])
  const playlists = usePlaylists()
  // The player asks this to go past the end (or start) of the current album; filled in once the queue exists.
  const edgeRef = useRef<(direction: 1 | -1) => boolean>(() => false)
  const onEdge = useCallback((direction: 1 | -1) => edgeRef.current(direction), [])
  const player = usePlayer(setToast, isDisliked, onEdge, createNativeAudio)
  const { playAt, toggle } = player
  useNowPlaying(player)
  usePlayHistory(player)

  const nav = useNavigation()
  const { view, goTo, goBack, canGoBack } = nav
  const loaded = useLoadedAlbums()
  const queue = useQueue({ playAt, addAlbum: loaded.addAlbum, setToast })
  // What the player has now, for the radio to notice something else started while it was finding a song.
  const playingRef = useRef({ album: player.state.album, index: player.state.index })
  playingRef.current = { album: player.state.album, index: player.state.index }
  const playing = useCallback(() => playingRef.current, [])
  const radio = useRadio({ playAt, addAlbum: loaded.addAlbum, setToast, playing })
  // Past the end of a queue, or of an album played on its own, similar songs play on.
  edgeRef.current = direction => {
    if (queue.step(direction)) return true
    const { track, state } = player
    if (direction !== 1 || !track) return false
    return radio.start({ title: track.title, artist: track.artist ?? state.album?.artist })
  }
  const loader = useAlbumLoader({ loaded, nav, play: queue.playAlbumAt, setToast })
  const { loadSource, openSearchAlbum, hashFor } = loader
  const { searches, runSearch } = useSearches({ page: nav.page, nav })

  const submitSearch = useCallback(
    (input: string) => (looksLikeSource(input) ? loadSource(input) : void runSearch(input)),
    [loadSource, runSearch]
  )
  const searchArtist = useCallback((artist: string) => void runSearch(artist.trim().slice(0, 200)), [runSearch])

  const playSong = useCallback(
    (song: SearchSong) => {
      const hash = hashFor(song.album.id)
      if (hash && player.state.album?.infoHash === hash && player.track?.key === song.key) return toggle()
      openSearchAlbum(song.album, { key: song.key })
    },
    [hashFor, openSearchAlbum, player.state.album, player.track, toggle]
  )

  const isSongPlaying = (song: SearchSong): boolean =>
    player.track?.key === song.key &&
    player.state.album?.infoHash !== undefined &&
    hashFor(song.album.id) === player.state.album.infoHash

  const goHome = useCallback(() => goTo({ kind: 'home' }), [goTo])
  const goSettings = useCallback(
    (section: SettingsSection = 'appearance') => goTo({ kind: 'settings', section }),
    [goTo]
  )
  const goPlugins = useCallback(() => goSettings('plugins'), [goSettings])
  const goCharts = useCallback(() => goSettings('charts'), [goSettings])

  // Android back: close Now Playing, then go back a page. Listening replaces the system's handling, so the listener is
  // only registered while there is something to go back to; otherwise back leaves the app as usual.
  const showNowPlaying = nowPlayingOpen && player.track !== null
  const canHandleBack = showNowPlaying || canGoBack
  const backRef = useRef(() => {})
  backRef.current = () => (showNowPlaying ? setNowPlayingOpen(false) : goBack())
  useEffect(() => {
    if (!canHandleBack) return
    const listener = onBackButtonPress(() => backRef.current()).catch(err => {
      console.error('[back] no back button events:', err)
    })
    return () => void listener.then(l => l?.unregister())
  }, [canHandleBack])

  // The tab stays lit on the pages opened from it (an album, search results).
  const lastTab = useRef<Tab>('home')
  const tab = tabOf(view) ?? lastTab.current
  lastTab.current = tab
  const isTabRoot = view.kind === tab

  const playingHash = player.state.album?.infoHash ?? null

  return (
    <ArtistSearchContext.Provider value={searchArtist}>
      <div className={`mobile-app ${player.track ? 'has-player' : ''}`}>
        <MobileTopBar
          // A new page starts with the search field closed; a search page opens it with its query.
          key={view.kind === 'search' ? `search:${view.query}` : view.kind}
          title={isTabRoot ? TAB_TITLES[tab] : ''}
          query={view.kind === 'search' ? view.query : undefined}
          onSubmit={submitSearch}
          onBack={!isTabRoot && canGoBack ? goBack : undefined}
          onSettings={view.kind === 'library' ? () => goSettings() : undefined}
        />
        <main className="content" ref={nav.contentRef} onScroll={e => nav.rememberScroll(e.currentTarget.scrollTop)}>
          {view.kind === 'library' ? (
            <LibraryPage
              likedCount={ratings.songs.filter(song => song.rating === 1).length}
              playlists={playlists.playlists}
              onLiked={() => goTo({ kind: 'liked' })}
              onSaved={() => goTo({ kind: 'saved' })}
              onPlaylist={id => goTo({ kind: 'playlist', id })}
            />
          ) : (
            <PageContent
              view={view}
              albums={loaded.albums}
              searches={searches}
              player={player}
              queue={queue.queue}
              ratings={ratings}
              playlists={playlists}
              looks={looks}
              onOpenAlbum={loader.openAlbum}
              onOpenSearchAlbum={openSearchAlbum}
              onOpenLibraryAlbum={loader.openLibraryAlbum}
              onPlaySong={playSong}
              isSongPlaying={isSongPlaying}
              onRetrySearch={query => void runSearch(query, false)}
              onPlayAlbumAt={queue.playAlbumAt}
              onStartQueue={queue.startQueue}
              onSettings={goSettings}
              onManagePlugins={goPlugins}
              onManageCharts={goCharts}
              onHome={goHome}
            />
          )}
        </main>
        <MiniPlayer player={player} onOpen={() => setNowPlayingOpen(true)} />
        <TabBar active={tab} onSelect={next => goTo({ kind: next })} />
        {showNowPlaying && (
          <NowPlaying
            player={player}
            ratings={ratings}
            playlists={playlists}
            mode={looks.appearance.mode}
            queue={queue.queue ? queueEdges(queue.queue) : undefined}
            onOpenAlbum={() => {
              setNowPlayingOpen(false)
              if (playingHash) loader.openAlbum(playingHash)
            }}
            onClose={() => setNowPlayingOpen(false)}
          />
        )}
        {toast && (
          <div className="toast" role="status">
            <span>{toast}</span>
            <button type="button" className="icon-button" onClick={() => setToast(null)} aria-label="Dismiss">
              <Icon name="close" size={18} />
            </button>
          </div>
        )}
      </div>
    </ArtistSearchContext.Provider>
  )
}
