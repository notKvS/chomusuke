import { useCallback, useRef, useState } from 'react'
import type { Album, SongRef } from '../../shared/types'
import {
  insertQueueItem,
  moveQueueItem,
  type Queue,
  type QueuePlacement,
  removeQueueItem,
  shuffle,
  stepQueue
} from './queue'

export interface PlaybackContext {
  album: Album | null
  index: number
}

/**
 * Plays a queue of songs from any torrents (a playlist, or the liked songs). Each song's torrent is loaded in the
 * background (no page change) and only that song is handed to the player, which calls `step` when it runs off the end.
 * Songs that fail to load are skipped with a toast.
 */
export function useQueue({
  playAt,
  addAlbum,
  setToast
}: {
  playAt: (album: Album, index: number) => void
  /** Called with each album loaded for the queue, so it shows in the sidebar. */
  addAlbum: (album: Album) => void
  setToast: (message: string) => void
}) {
  const [queue, setQueue] = useState<Queue | null>(null)
  const queueRef = useRef<Queue | null>(null)
  const queueLoad = useRef(0)

  const setCurrentQueue = useCallback((next: Queue | null) => {
    queueRef.current = next
    setQueue(next)
  }, [])

  /** Loads the queue item's torrent (no page change) and plays just that song; the queue then moves on. */
  const playQueueAt = useCallback(
    async (q: Queue, position: number): Promise<void> => {
      const item = q.items[position]
      if (!item) return setCurrentQueue(null)
      const current = { ...q, position }
      setCurrentQueue(current)
      const id = ++queueLoad.current
      // The main process opens it from where it was saved, or from whichever plugin can still play it.
      const result = await window.chomusuke.openSong(item)
      if (id !== queueLoad.current) return // something else started playing
      const track = result.ok ? result.album.tracks.find(t => t.key === (result.startKey ?? item.key)) : undefined
      if (!result.ok || !track) {
        setToast(result.ok ? `Couldn’t find “${item.title}” — skipping it.` : `${result.error} Skipping it.`)
        const latest = queueRef.current
        return latest ? playQueueAt(latest, position + 1) : undefined
      }
      // From another source than the one it was saved from: say so.
      if (result.notice) setToast(result.notice)
      const album = result.album
      addAlbum(album)
      playAt({ ...album, tracks: [track] }, 0)
    },
    [playAt, addAlbum, setToast, setCurrentQueue]
  )

  /** Moves past the end (or start) of the current song; false when there's no queue or nowhere to go. */
  const step = useCallback(
    (direction: 1 | -1): boolean => {
      const q = queueRef.current
      const position = stepQueue(q, direction)
      if (!q || position === null) return false
      void playQueueAt(q, position)
      return true
    },
    [playQueueAt]
  )

  /** Starts playing `items` from `start`, or from the top of a shuffled copy. */
  const startQueue = useCallback(
    (label: string, items: SongRef[], start: number, options: { shuffle?: boolean; playlistId?: string } = {}) => {
      const list = options.shuffle ? shuffle(items) : items
      void playQueueAt({ label, items: list, position: 0, playlistId: options.playlistId }, options.shuffle ? 0 : start)
    },
    [playQueueAt]
  )

  const queueForPlayback = useCallback(
    async ({ album, index }: PlaybackContext): Promise<Queue | null> => {
      if (!album || index < 0) return null
      const tracks = album.tracks.slice(index)
      const refs = await Promise.all(tracks.map(track => window.chomusuke.getSongRef(album.infoHash, track.key)))
      const items = refs.filter((song): song is SongRef => song !== null)
      if (items.length !== tracks.length) setToast('Some songs from the current album couldn’t be kept in the queue.')
      return items.length > 0 ? { label: 'Queue', items, position: 0 } : null
    },
    [setToast]
  )

  const add = useCallback(
    async (item: SongRef, placement: QueuePlacement, context: PlaybackContext): Promise<void> => {
      let current = queueRef.current
      if (!current) current = await queueForPlayback(context)
      // A queue may have started while the album references were being collected.
      current = queueRef.current ?? current
      if (!current) {
        const next = { label: 'Queue', items: [item], position: -1 }
        if (placement === 'next' && !context.album) void playQueueAt(next, 0)
        else setCurrentQueue(next)
        return
      }
      const editable: Queue = { label: 'Queue', items: current.items, position: current.position }
      setCurrentQueue(insertQueueItem(editable, item, placement))
    },
    [playQueueAt, queueForPlayback, setCurrentQueue]
  )

  const addNext = useCallback((item: SongRef, context: PlaybackContext) => add(item, 'next', context), [add])
  const addLast = useCallback((item: SongRef, context: PlaybackContext) => add(item, 'last', context), [add])

  const playAtPosition = useCallback(
    (position: number) => {
      const current = queueRef.current
      if (current?.items[position]) void playQueueAt(current, position)
    },
    [playQueueAt]
  )

  const remove = useCallback(
    (index: number) => {
      const current = queueRef.current
      if (current) setCurrentQueue(removeQueueItem(current, index))
    },
    [setCurrentQueue]
  )

  const move = useCallback(
    (from: number, to: number) => {
      const current = queueRef.current
      if (current) setCurrentQueue(moveQueueItem(current, from, to))
    },
    [setCurrentQueue]
  )

  const clear = useCallback(() => {
    queueLoad.current++
    setCurrentQueue(null)
  }, [setCurrentQueue])

  /** Playing from an album page or search ends any queue that was playing. */
  const playAlbumAt = useCallback(
    (album: Album, index: number) => {
      queueLoad.current++
      setCurrentQueue(null)
      playAt(album, index)
    },
    [playAt, setCurrentQueue]
  )

  return {
    queue,
    step,
    startQueue,
    playAlbumAt,
    playAt: playAtPosition,
    addNext,
    addLast,
    remove,
    move,
    clear
  }
}
