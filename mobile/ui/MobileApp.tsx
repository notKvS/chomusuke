import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useRef, useState } from 'react'
import { ArtistSearchContext } from '../../src/renderer/src/components/ArtistLink'
import { Icon } from '../../src/renderer/src/components/Icon'
import type { View } from '../../src/renderer/src/navigation'
import { PageContent } from '../../src/renderer/src/PageContent'
import { queueEdges } from '../../src/renderer/src/queue'
import { useAppearance } from '../../src/renderer/src/theme/useAppearance'
import { useShell } from '../../src/renderer/src/useShell'
import { useToast } from '../../src/renderer/src/useToast'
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
 * The phone shell: the same `useShell` as the desktop `App`, laid out as a top bar with search, the page, a mini player and
 * bottom tabs. The mini player opens Now Playing full screen.
 */
export function MobileApp() {
  const [toast, setToast] = useToast()
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const looks = useAppearance()
  const shell = useShell(setToast, createNativeAudio)
  const { ratings, playlists, player, nav, loaded, queue, loader, searches, runSearch, goSettings } = shell
  const { view, goTo, goBack, canGoBack } = nav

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
    <ArtistSearchContext.Provider value={shell.searchArtist}>
      <div className={`mobile-app ${player.track ? 'has-player' : ''}`}>
        <MobileTopBar
          // A new page starts with the search field closed; a search page opens it with its query.
          key={view.kind === 'search' ? `search:${view.query}` : view.kind}
          title={isTabRoot ? TAB_TITLES[tab] : ''}
          query={view.kind === 'search' ? view.query : undefined}
          onSubmit={shell.submitSearch}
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
              onOpenSearchAlbum={loader.openSearchAlbum}
              onOpenLibraryAlbum={loader.openLibraryAlbum}
              onPlaySong={shell.playSong}
              isSongPlaying={shell.isSongPlaying}
              onRetrySearch={query => void runSearch(query, false)}
              onPlayAlbumAt={queue.playAlbumAt}
              onStartQueue={queue.startQueue}
              onSettings={goSettings}
              onManagePlugins={shell.goPlugins}
              onManageCharts={shell.goCharts}
              onHome={shell.goHome}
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
