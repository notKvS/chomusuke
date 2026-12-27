import { onBackButtonPress } from '@tauri-apps/api/app'
import { useEffect, useRef, useState } from 'react'
import { ArtistSearchContext } from '../../src/renderer/src/components/ArtistLink'
import { Icon } from '../../src/renderer/src/components/Icon'
import { Particles } from '../../src/renderer/src/components/mascot/Particles'
import { Splash } from '../../src/renderer/src/components/mascot/Splash'
import { NowPlaying } from '../../src/renderer/src/components/NowPlaying'
import { SECTION_TITLES } from '../../src/renderer/src/components/settings/SettingsView'
import { PageContent } from '../../src/renderer/src/PageContent'
import { queueEdges } from '../../src/renderer/src/queue'
import { useAppearance } from '../../src/renderer/src/theme/useAppearance'
import { useShell } from '../../src/renderer/src/useShell'
import { useToast } from '../../src/renderer/src/useToast'
import { LibraryPage } from './components/LibraryPage.tsx'
import { MiniPlayer } from './components/MiniPlayer.tsx'
import { MobileTopBar } from './components/MobileTopBar.tsx'
import { TabBar } from './components/TabBar.tsx'
import { createNativeAudio } from './native-audio-tauri.ts'
import { TAB_TITLES, type Tab, tabOf } from './tabs.ts'
import './mobile.css'

export function MobileApp() {
  const [toast, setToast] = useToast()
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const shell = useShell(setToast, createNativeAudio)
  const looks = useAppearance(shell.player.state.album?.coverUrl)
  const [showSplash] = useState(looks.appearance.splash)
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
  // A settings section is a page under the Settings list, with a back button and its own name.
  const settingsSection = view.kind === 'settings' ? view.section : undefined
  const isTabRoot = view.kind === tab && !settingsSection

  const playingHash = player.state.album?.infoHash ?? null

  return (
    <ArtistSearchContext.Provider value={shell.searchArtist}>
      <div className={`mobile-app ${player.track ? 'has-player' : ''}`}>
        {looks.appearance.particles !== 'off' && (
          <Particles kind={looks.appearance.particles} count={looks.appearance.particleCount} />
        )}
        <MobileTopBar
          // A new page starts with the search field closed; a search page opens it with its query.
          key={view.kind === 'search' ? `search:${view.query}` : view.kind}
          title={isTabRoot ? TAB_TITLES[tab] : settingsSection ? SECTION_TITLES[settingsSection] : ''}
          query={view.kind === 'search' ? view.query : undefined}
          onSubmit={shell.submitSearch}
          onBack={!isTabRoot && canGoBack ? goBack : undefined}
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
              onOpenAlbum={loader.openLoadedAlbum}
              onOpenSearchAlbum={loader.openSearchAlbum}
              onOpenRecent={loader.openRecent}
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
        <TabBar
          active={tab}
          onSelect={next =>
            next === 'settings'
              ? goSettings()
              : next === 'search'
                ? goTo({ kind: 'search', query: '' })
                : goTo({ kind: next })
          }
        />
        {showNowPlaying && (
          <NowPlaying
            player={player}
            ratings={ratings}
            playlists={playlists}
            mode={looks.shown.mode}
            seekThumb={looks.appearance.seekThumb}
            queue={queue.queue ? queueEdges(queue.queue) : undefined}
            onOpenAlbum={() => {
              setNowPlayingOpen(false)
              if (playingHash) loader.openAlbum(playingHash)
            }}
            lyricsOpen={lyricsOpen}
            onToggleLyrics={() => setLyricsOpen(open => !open)}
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
        {showSplash && <Splash />}
      </div>
    </ArtistSearchContext.Provider>
  )
}
