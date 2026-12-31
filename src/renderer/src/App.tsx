import { useCallback, useEffect, useState } from 'react'
import { ArtistSearchContext } from './components/ArtistLink'
import { Icon } from './components/Icon'
import { LyricsPanel } from './components/LyricsPanel'
import { Particles } from './components/mascot/Particles'
import { Splash } from './components/mascot/Splash'
import { NowPlaying } from './components/NowPlaying'
import { PlayerBar } from './components/PlayerBar'
import { QueuePanel } from './components/QueuePanel'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { UpdatePrompt } from './components/UpdatePrompt'
import { sidebarKey } from './navigation'
import { PageContent } from './PageContent'
import { queueEdges } from './queue'
import { seekKeyDelta, seekStep } from './seek-step'
import { useAppearance } from './theme/useAppearance'
import { useAutoBackup } from './useAutoBackup'
import { useShell } from './useShell'
import { useSidebarCollapsed } from './useSidebarCollapsed'
import { useToast } from './useToast'

export function App() {
  const [toast, setToast] = useToast()
  const [sidePanel, setSidePanel] = useState<'lyrics' | 'queue' | null>(null)
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false)
  const [sidebarCollapsed, toggleSidebar] = useSidebarCollapsed()
  const shell = useShell(setToast)
  const looks = useAppearance(shell.player.state.album?.coverUrl)
  // Decided once at launch: turning the setting on later shouldn't replay the splash.
  const [showSplash] = useState(looks.appearance.splash)
  const { ratings, playlists, player, nav, loaded, queue, loader, searches, runSearch, goHome, goSettings } = shell
  const { toggle, seek, audio, next, prev } = player
  const { view, goTo } = nav
  useAutoBackup(looks.appearance)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNowPlayingOpen(false)
      const target = e.target as HTMLElement
      const delta = seekKeyDelta(e, seekStep())
      if (delta !== null) {
        // Fields, sliders, menus and lists use the arrows themselves.
        if (target.closest('input, textarea, select, [role="menu"], [role="listbox"], [role="slider"]')) return
        if (!Number.isFinite(audio.duration)) return
        e.preventDefault()
        seek(audio.currentTime + delta)
        return
      }
      if (e.code !== 'Space' || target.closest('input, button, textarea')) return
      e.preventDefault()
      toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, seek, audio])

  useEffect(
    () =>
      window.chomusuke.onTrayCommand(command => {
        if (command === 'toggle') toggle()
        else if (command === 'next') next()
        else prev()
      }),
    [toggle, next, prev]
  )

  const goPlaylist = useCallback((id: string) => goTo({ kind: 'playlist', id }), [goTo])
  const createPlaylist = useCallback(
    async (name: string) => {
      const result = await playlists.create(name)
      if (result.id) goPlaylist(result.id)
      return result.error
    },
    [playlists, goPlaylist]
  )

  const playingHash = player.state.album?.infoHash ?? null
  const lyricsOpen = sidePanel === 'lyrics'
  const queueOpen = sidePanel === 'queue'
  const togglePanel = (panel: Exclude<typeof sidePanel, null>) =>
    setSidePanel(current => (current === panel ? null : panel))

  return (
    <ArtistSearchContext.Provider value={shell.searchArtist}>
      <div
        className={`app ${player.track ? 'has-player' : ''} ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''} ${sidePanel && player.track ? 'has-side-panel' : ''}`}
      >
        {looks.appearance.particles !== 'off' && (
          <Particles kind={looks.appearance.particles} count={looks.appearance.particleCount} />
        )}
        <TopBar
          onSubmit={shell.submitSearch}
          onHome={goHome}
          playing={player.state.isPlaying}
          canGoBack={nav.canGoBack}
          canGoForward={nav.canGoForward}
          onBack={nav.goBack}
          onForward={nav.goForward}
        />
        <Sidebar
          active={sidebarKey(view)}
          albums={loaded.albums}
          playingAlbum={playingHash}
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
          onHome={goHome}
          onExplore={() => goTo({ kind: 'explore' })}
          onSettings={() => goSettings()}
          onLiked={() => goTo({ kind: 'liked' })}
          likedCount={ratings.songs.filter(song => song.rating === 1).length}
          onQueue={() => goTo({ kind: 'queue' })}
          queueCount={queue.queue?.items.length ?? 0}
          onSaved={() => goTo({ kind: 'saved' })}
          playlists={playlists.playlists}
          onOpenPlaylist={goPlaylist}
          onCreatePlaylist={createPlaylist}
          onOpenAlbum={loader.openLoadedAlbum}
          onOpenFile={loader.openFile}
        />
        <main className="content" ref={nav.contentRef} onScroll={e => nav.rememberScroll(e.currentTarget.scrollTop)}>
          <PageContent
            view={view}
            albums={loaded.albums}
            searches={searches}
            player={player}
            queue={queue.queue}
            ratings={ratings}
            playlists={playlists}
            songActions={shell.songActions}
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
            onPlayQueueAt={queue.playAt}
            onMoveQueueItem={queue.move}
            onRemoveQueueItem={queue.remove}
            onClearQueue={queue.clear}
            onSettings={goSettings}
            onManagePlugins={shell.goPlugins}
            onManageCharts={shell.goCharts}
            onHome={goHome}
          />
        </main>
        <PlayerBar
          player={player}
          onOpenAlbum={() => playingHash && loader.openAlbum(playingHash)}
          ratings={ratings}
          playlists={playlists}
          seekThumb={looks.appearance.seekThumb}
          queue={queue.queue ? { label: queue.queue.label, ...queueEdges(queue.queue) } : undefined}
          lyricsOpen={lyricsOpen}
          queueOpen={queueOpen}
          onToggleLyrics={() => togglePanel('lyrics')}
          onToggleQueue={() => togglePanel('queue')}
          onExpand={() => setNowPlayingOpen(true)}
        />
        <LyricsPanel player={player} open={lyricsOpen} />
        <QueuePanel
          queue={queue.queue}
          open={queueOpen}
          onPlay={queue.playAt}
          onMove={queue.move}
          onRemove={queue.remove}
          onClear={queue.clear}
          onClose={() => setSidePanel(null)}
        />
        {nowPlayingOpen && player.track && (
          <NowPlaying
            wide
            player={player}
            ratings={ratings}
            playlists={playlists}
            mode={looks.shown.mode}
            seekThumb={looks.appearance.seekThumb}
            queue={queue.queue}
            onOpenAlbum={() => {
              setNowPlayingOpen(false)
              if (playingHash) loader.openAlbum(playingHash)
            }}
            lyricsOpen={lyricsOpen}
            queueOpen={queueOpen}
            onToggleLyrics={() => togglePanel('lyrics')}
            onToggleQueue={() => togglePanel('queue')}
            onPlayQueueAt={queue.playAt}
            onMoveQueueItem={queue.move}
            onRemoveQueueItem={queue.remove}
            onClearQueue={queue.clear}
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
        <UpdatePrompt />
        {showSplash && <Splash />}
      </div>
    </ArtistSearchContext.Provider>
  )
}
