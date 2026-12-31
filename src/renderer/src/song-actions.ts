import type { SearchSong, SongRef } from '../../shared/types'

export type SongTarget =
  | { kind: 'known'; song: SongRef }
  | { kind: 'loaded'; infoHash: string; key: string; title: string; artist?: string }
  | { kind: 'search'; song: SearchSong }

export interface SongActions {
  playNext(target: SongTarget): Promise<boolean>
  addToQueue(target: SongTarget): Promise<boolean>
  addToPlaylist(target: SongTarget, playlistId: string): Promise<boolean>
  rate(target: SongTarget, rating: 0 | 1 | -1): Promise<boolean>
}

export function songTargetDetails(target: SongTarget): {
  infoHash: string
  key: string
  title: string
  artist?: string
} {
  if (target.kind === 'known') return target.song
  if (target.kind === 'loaded') return target
  return { infoHash: '', key: target.song.key, title: target.song.title, artist: target.song.artist }
}

export function songTargetTitle(target: SongTarget): string {
  return target.kind === 'known' ? target.song.title : target.kind === 'loaded' ? target.title : target.song.title
}
