import type { Album, SongRef, Track } from '../shared/types.ts'
import { HLS_MIME } from './hls.ts'
import type { HttpPlayable, HttpTrack } from './providers/types.ts'
import { SourceError } from './source.ts'

export const MIME_BY_EXTENSION: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  webm: 'audio/webm',
  flac: 'audio/flac',
  wav: 'audio/wav',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
}
const FORMAT_BY_MIME: Record<string, string> = {
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/aac': 'AAC',
  'audio/ogg': 'OGG',
  'audio/webm': 'WEBM',
  'audio/flac': 'FLAC',
  'audio/wav': 'WAV'
}

export const extensionOf = (url: string): string => {
  try {
    const name = new URL(url).pathname.split('/').pop() ?? ''
    return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  } catch {
    return ''
  }
}

const slug = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)

/**
 * The album a stream plugin's tracks make, with track URLs `${baseUrl}/${id}/${index}` on the stream server. `files` are
 * what that server serves by index: the tracks, then the cover as one more file (the player may only load images from
 * the stream server).
 */
export function httpAlbum(playable: HttpPlayable, baseUrl: string): { album: Album; files: HttpTrack[] } {
  if (playable.tracks.length === 0) throw new SourceError('That source has no playable tracks.')
  const base = `${baseUrl}/${playable.id}`
  const artist = playable.hints?.artist ?? playable.artist
  const tracks: Track[] = playable.tracks.map((t, index) => ({
    id: `${playable.id}:${index}`,
    key: `${index + 1}-${slug(t.title) || 'track'}`,
    fileIndex: index,
    title: t.title,
    artist: t.artist ?? artist,
    trackNo: playable.tracks.length > 1 ? index + 1 : undefined,
    duration: t.duration,
    format: t.format ?? FORMAT_BY_MIME[t.mime ?? ''] ?? (extensionOf(t.url ?? '').toUpperCase() || 'STREAM'),
    size: 0,
    url: `${base}/${index}`,
    ...(t.mime === HLS_MIME ? { hls: true as const } : {})
  }))
  const files: HttpTrack[] = [...playable.tracks]
  let coverUrl: string | undefined
  if (playable.coverUrl) {
    files.push({ title: 'Cover', url: playable.coverUrl })
    coverUrl = `${base}/${files.length - 1}`
  }
  const album: Album = {
    infoHash: playable.id,
    source: 'http',
    title: playable.hints?.title ?? playable.title,
    artist,
    coverUrl,
    tracks,
    totalSize: 0
  }
  return { album, files }
}

/** What's needed to rate a track and find it again later (the counterpart of TorrentEngine.songInfo). */
export function httpSongInfo(
  album: Album,
  origin: HttpPlayable['origin'],
  key: string
): Omit<SongRef, 'id' | 'fingerprint'> | undefined {
  const track = album.tracks.find(t => t.key === key)
  if (!track) return undefined
  return {
    infoHash: album.infoHash,
    key,
    title: track.title,
    artist: track.artist,
    album: album.title,
    duration: track.duration,
    http: origin
  }
}
