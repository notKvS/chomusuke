import { useCallback, useMemo, useRef } from 'react'
import type { SearchSong, SongRef, Track } from '../../shared/types'
import { log } from './log'
import type { SettingsSection } from './navigation'
import { openFirst } from './open-first'
import { rememberSearch } from './search-history'
import { type SongActions, type SongTarget, songTargetTitle } from './song-actions'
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
  const beforeNextRef = useRef<() => boolean>(() => false)
  const onEdge = useCallback((direction: 1 | -1) => edgeRef.current(direction), [])
  const onBeforeNext = useCallback(() => beforeNextRef.current(), [])
  const player = usePlayer(setToast, isDisliked, onEdge, createAudio, onBeforeNext)
  const { playAt, toggle } = player
  useNowPlaying(player)
  usePlayHistory(player)

  const nav = useNavigation()
  const { goTo } = nav
  const loaded = useLoadedAlbums()
  const queue = useQueue({ playAt, addAlbum: loaded.addAlbum, setToast })
  beforeNextRef.current = () => queue.step(1)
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
  const { loadSource, playSongResult, hashFor } = loader
  const { searches, runSearch } = useSearches({ page: nav.page, nav })

  /** A search, or a magnet link, info hash or torrent URL to open. Typed searches are kept for suggestions. */
  const submitSearch = useCallback(
    (input: string) => {
      if (looksLikeSource(input)) return loadSource(input)
      rememberSearch(input)
      void runSearch(input)
    },
    [loadSource, runSearch]
  )
  const searchArtist = useCallback((artist: string) => void runSearch(artist.trim().slice(0, 200)), [runSearch])

  const playSong = useCallback(
    (song: SearchSong) => {
      const hash = hashFor(song.album.id)
      if (hash && player.state.album?.infoHash === hash && player.track?.key === song.key) return toggle()
      playSongResult(song.album, song.key)
    },
    [hashFor, playSongResult, player.state.album, player.track, toggle]
  )

  const isSongPlaying = (song: SearchSong): boolean =>
    player.track?.key === song.key &&
    player.state.album?.infoHash !== undefined &&
    hashFor(song.album.id) === player.state.album.infoHash

  const resolveSongTarget = useCallback(
    async (target: SongTarget): Promise<SongRef | null> => {
      if (target.kind === 'known') return target.song
      if (target.kind === 'loaded') {
        const song = await window.chomusuke.getSongRef(target.infoHash, target.key)
        if (!song) setToast(`Couldn’t add “${target.title}” because its source is no longer loaded.`)
        return song
      }

      const result = await openFirst(
        [target.song.album.id, ...(target.song.album.alsoOn ?? [])],
        id => window.chomusuke.openResult(id),
        () => true
      )
      if (!result.ok) {
        setToast(result.error)
        return null
      }
      const key = result.startKey ?? target.song.key
      const track = result.album.tracks.find(item => item.key === key)
      if (!track) {
        setToast(`Couldn’t find “${target.song.title}” among that result’s playable tracks.`)
        return null
      }
      loaded.addAlbum({ ...result.album, coverUrl: target.song.album.artwork ?? result.album.coverUrl })
      const song = await window.chomusuke.getSongRef(result.album.infoHash, track.key)
      if (!song) {
        setToast(`Couldn’t remember “${target.song.title}” from that source.`)
        return null
      }
      if (result.notice) setToast(result.notice)
      return song
    },
    [loaded.addAlbum, setToast]
  )

  const withSong = useCallback(
    async (target: SongTarget, action: (song: SongRef) => Promise<void>, failure: string): Promise<boolean> => {
      try {
        const song = await resolveSongTarget(target)
        if (!song) return false
        await action(song)
        return true
      } catch (err) {
        log.error('song action failed:', err)
        setToast(failure)
        return false
      }
    },
    [resolveSongTarget, setToast]
  )

  const songActions = useMemo<SongActions>(
    () => ({
      playNext: target =>
        withSong(
          target,
          async song => {
            await queue.addNext(song, playing())
            setToast(`“${song.title}” will play next.`)
          },
          `Couldn’t queue “${songTargetTitle(target)}”.`
        ),
      addToQueue: target =>
        withSong(
          target,
          async song => {
            await queue.addLast(song, playing())
            setToast(`Added “${song.title}” to the queue.`)
          },
          `Couldn’t add “${songTargetTitle(target)}” to the queue.`
        ),
      addToPlaylist: (target, playlistId) =>
        withSong(
          target,
          async song => {
            await playlists.addSongs(playlistId, [song])
            setToast(`Added “${song.title}” to the playlist.`)
          },
          `Couldn’t add “${songTargetTitle(target)}” to the playlist.`
        ),
      rate: (target, rating) =>
        withSong(
          target,
          song => ratings.rateSong(song, rating),
          `Couldn’t update the rating for “${songTargetTitle(target)}”.`
        )
    }),
    [playlists, queue, ratings, setToast, withSong, playing]
  )

  const goHome = useCallback(() => goTo({ kind: 'home' }), [goTo])
  const goSettings = useCallback((section?: SettingsSection) => goTo({ kind: 'settings', section }), [goTo])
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
    songActions,
    goHome,
    goSettings,
    goPlugins,
    goCharts
  }
}
