// A list of songs from any torrents, played in order (a playlist, or the liked songs). Pure, so it runs in unit tests.
import type { SongRef } from '../../shared/types.ts'

export interface Queue {
  label: string
  playlistId?: string
  items: SongRef[]
  /** -1 means the queue has been assembled but nothing in it has started yet. */
  position: number
}

export type QueuePlacement = 'next' | 'last'

/** A shuffled copy (Fisher–Yates). `random` returns [0, 1) like Math.random, and is swappable for tests. */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const list = [...items]
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list
}

/** The position one step forward (1) or back (-1), or null past either end of the queue. */
export function stepQueue(queue: Queue | null, direction: 1 | -1): number | null {
  if (!queue) return null
  const position = queue.position + direction
  return position >= 0 && position < queue.items.length ? position : null
}

export function queueEdges(queue: Queue): { hasNext: boolean; hasPrev: boolean } {
  return { hasNext: queue.position + 1 < queue.items.length, hasPrev: queue.position > 0 }
}

export function insertQueueItem(queue: Queue, item: SongRef, placement: QueuePlacement): Queue {
  const index = placement === 'next' ? Math.max(0, queue.position + 1) : queue.items.length
  return { ...queue, items: [...queue.items.slice(0, index), item, ...queue.items.slice(index)] }
}

export function removeQueueItem(queue: Queue, index: number): Queue | null {
  if (index < 0 || index >= queue.items.length) return queue
  const items = queue.items.filter((_, itemIndex) => itemIndex !== index)
  if (items.length === 0) return null
  return { ...queue, items, position: index <= queue.position ? queue.position - 1 : queue.position }
}

export function moveQueueItem(queue: Queue, from: number, to: number): Queue {
  if (from < 0 || to < 0 || from >= queue.items.length || to >= queue.items.length || from === to) return queue
  const items = [...queue.items]
  const [item] = items.splice(from, 1)
  items.splice(to, 0, item)
  let { position } = queue
  if (from === position) position = to
  else if (from < position && to >= position) position--
  else if (from > position && to <= position) position++
  return { ...queue, items, position }
}
