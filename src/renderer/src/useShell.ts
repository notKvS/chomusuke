import { useCallback, useRef } from 'react'
import type { SearchSong, Track } from '../../shared/types'
import type { SettingsSection } from './navigation'
import { looksLikeSource } from './source'
import { useAlbumLoader, useLoadedAlbums } from './useAlbumLoader'
import { useNavigation } from './useNavigation'
import { useNowPlaying } from './useNowPlaying'
import { type AudioOutput, usePlayer } from './usePlayer'
import { usePlayHistory } from './usePlayHistory'
import { usePlaylists } from './usePlaylists'
import { useQueue } from './useQueue'
import { useRadio } from './useRadio'
import { useRatings } from './useRatings'
import { useSearches } from './useSearches'

/**
 * What both shells (desktop `App`, phone `MobileApp`) share: the player with its queue and radio, navigation, album
 * loading, search, and the actions their pages call. Each shell only lays it out.
 */
export function useShell(setToast: (message: string | null) => void, createAudio?: () => AudioOutput) {
  const ratings = useRatings()
  const { ratingOf } = ratings
  // Disliked songs are skipped when an album plays on (the track id starts with its torrent's info hash).
  const isDisliked = useCallback((track: Track) => ratingOf(track.id.slice(0, 40), track).rating === -1, [ratingOf])
  const playlists = usePlaylists()
  // The player asks this to go past the end (or start) of the current album; filled in once the queue exists.
  const edgeRef = useRef<(direction: 1 | -1) => boolean>(() => false)
  const onEdge = useCallback((direction: 1 | -1) => edgeRef.current(direction), [])
  const player = usePlayer(setToast, isDisliked, onEdge, createAudio)
  const { playAt, toggle } = player
  useNowPlaying(player)
  usePlayHistory(player)

  const nav = useNavigation()
  const { goTo } = nav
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

  /** A search, or a magnet link, info hash or torrent URL to open. */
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

  return {
    ratings,
    playlists,
    player,
    nav,
    loaded,
    queue,
    loader,
    searches,
    runSearch,
    submitSearch,
    searchArtist,
    playSong,
    isSongPlaying,
    goHome,
    goSettings,
    goPlugins,
    goCharts
  }
}
