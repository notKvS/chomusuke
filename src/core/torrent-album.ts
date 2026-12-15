import type { Album, SourceHints, Track } from '../shared/types.ts'
import { buildLibrary } from './library.ts'
import { SourceError } from './source.ts'

/** The parts of a torrent's metadata an album is built from, whichever engine parsed it. */
export interface TorrentMeta {
  infoHash: string
  name: string
  pieceLength: number
  files: { path: string; length: number }[]
}

export const MEDIA_TYPES: Record<string, string> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp'
}

// Caps against hostile metadata: real albums and discographies stay far below these.
const MAX_FILES = 50_000
const MAX_TRACKS = 5_000
const MAX_PIECE_LENGTH = 64 * 1024 * 1024

const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase()

const isUnsafePath = (filePath: string): boolean =>
  /^([/\\]|[A-Za-z]:)/.test(filePath) || filePath.split(/[/\\]/).includes('..')

/**
 * Builds the album for a torrent and the file indexes that may be streamed, each with a fixed MIME type.
 * Checking that paths stay inside the store folder needs `node:path` and is left to the caller.
 */
export function albumFromTorrent(
  meta: TorrentMeta,
  hints: SourceHints,
  mediaBaseUrl: string
): { album: Album; servable: Map<number, string> } {
  if (meta.files.some(f => isUnsafePath(f.path))) {
    throw new SourceError('This torrent contains unsafe file paths and was blocked.')
  }
  if (meta.files.length > MAX_FILES || meta.pieceLength > MAX_PIECE_LENGTH) {
    throw new SourceError('This torrent is too large to open.')
  }

  const library = buildLibrary(
    meta.name,
    meta.files.map(f => ({ path: f.path, length: f.length }))
  )
  if (library.tracks.length === 0) throw new SourceError("This torrent doesn't contain any playable audio.")
  library.tracks = library.tracks.slice(0, MAX_TRACKS)

  const base = `${mediaBaseUrl}/${meta.infoHash}`
  const servable = new Map<number, string>()
  const artist = hints.artist ?? library.artist

  const tracks: Track[] = library.tracks.map(t => {
    servable.set(t.fileIndex, MEDIA_TYPES[t.format.toLowerCase()])
    return {
      ...t,
      id: `${meta.infoHash}:${t.fileIndex}`,
      artist: t.artist ?? artist,
      url: `${base}/${t.fileIndex}`
    }
  })

  let coverUrl: string | undefined
  if (library.coverIndex !== undefined) {
    const coverMime = MEDIA_TYPES[extensionOf(meta.files[library.coverIndex].path)]
    if (coverMime) {
      servable.set(library.coverIndex, coverMime)
      coverUrl = `${base}/${library.coverIndex}`
    }
  }

  return {
    servable,
    album: {
      infoHash: meta.infoHash,
      title: hints.title ?? library.title,
      artist,
      coverUrl,
      tracks,
      totalSize: tracks.reduce((sum, t) => sum + t.size, 0)
    }
  }
}
