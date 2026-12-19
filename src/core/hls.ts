import { SourceError } from './source.ts'

/** The type a stream plugin gives a track whose `url` is an HLS playlist. */
export const HLS_MIME = 'application/vnd.apple.mpegurl'

const MAX_PLAYLIST_BYTES = 1_048_576
const MAX_PIECES = 5000
const PLAYLIST_TYPES = new Set([HLS_MIME, 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'])
const MAP_URI = /URI="([^"]*)"/

export interface HlsPlaylist {
  /** The playlist text, split on `\n` */
  lines: string[]
  /** Absolute upstream URL of each piece: the EXT-X-MAP first if there is one, then the segments in order */
  pieces: string[]
}

/** Whether a Content-Type names an HLS playlist. */
export function isHlsType(contentType: string | null | undefined): boolean {
  return !!contentType && PLAYLIST_TYPES.has(contentType.split(';')[0].trim().toLowerCase())
}

function resolve(reference: string, playlistUrl: string): string {
  try {
    return new URL(reference, playlistUrl).toString()
  } catch {
    throw new SourceError('That stream playlist has an address we cannot use.')
  }
}

/**
 * Reads a VOD media playlist. Anything we cannot serve piece by piece (live, variants, encryption, byte ranges, too
 * big) throws a SourceError.
 */
export function parseHlsPlaylist(text: string, playlistUrl: string): HlsPlaylist {
  if (new TextEncoder().encode(text).length > MAX_PLAYLIST_BYTES)
    throw new SourceError('That stream playlist is too big.')
  const lines = text.split('\n')
  if (lines[0].trim() !== '#EXTM3U') throw new SourceError("That stream isn't a playlist.")
  let vod = false
  const pieces: string[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue
    if (!line.startsWith('#')) {
      pieces.push(resolve(line, playlistUrl))
    } else if (line === '#EXT-X-PLAYLIST-TYPE:VOD' || line === '#EXT-X-ENDLIST') {
      vod = true
    } else if (line.startsWith('#EXT-X-STREAM-INF')) {
      throw new SourceError('That stream offers several qualities, which we cannot play yet.')
    } else if (line.startsWith('#EXT-X-KEY:')) {
      if (/METHOD=([^,]*)/.exec(line)?.[1] !== 'NONE') throw new SourceError('That stream is encrypted.')
    } else if (line.startsWith('#EXT-X-BYTERANGE')) {
      throw new SourceError('That stream uses byte ranges, which we cannot play.')
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const uri = MAP_URI.exec(line)?.[1]
      if (uri === undefined || line.includes('BYTERANGE'))
        throw new SourceError('That stream uses byte ranges, which we cannot play.')
      pieces.push(resolve(uri, playlistUrl))
    }
    if (pieces.length > MAX_PIECES) throw new SourceError('That stream is too long.')
  }
  if (!vod) throw new SourceError('That stream is live, which we cannot play.')
  return { lines, pieces }
}

/** The playlist with each piece's address replaced by `pieceUrl(n)`; every other line stays as it was. */
export function rewriteHlsPlaylist(playlist: HlsPlaylist, pieceUrl: (n: number) => string): string {
  let n = 0
  return playlist.lines
    .map(raw => {
      const line = raw.trim()
      if (line === '') return raw
      if (!line.startsWith('#')) return `${pieceUrl(n++)}${raw.endsWith('\r') ? '\r' : ''}`
      if (line.startsWith('#EXT-X-MAP:')) return raw.replace(MAP_URI, () => `URI="${pieceUrl(n++)}"`)
      return raw
    })
    .join('\n')
}

/** The type we serve a piece as, fixed by its extension rather than whatever the upstream says. */
export function pieceMime(url: string): string {
  let name = ''
  try {
    name = new URL(url).pathname.split('/').pop() ?? ''
  } catch {
    // fall through to the default
  }
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : ''
  if (extension === 'aac') return 'audio/aac'
  if (extension === 'ts') return 'video/mp2t'
  return 'audio/mp4'
}
