import { SourceError } from './source.ts'

/** The type a stream plugin gives a track whose `url` is an HLS playlist. */
export const HLS_MIME = 'application/vnd.apple.mpegurl'

const MAX_PLAYLIST_BYTES = 1_048_576
const MAX_PIECES = 5000
const PLAYLIST_TYPES = new Set([HLS_MIME, 'application/x-mpegurl', 'audio/mpegurl', 'audio/x-mpegurl'])
/** The media playlist tags the player gets as they are (none carries an address); EXT-X-MAP and EXT-X-KEY are rebuilt. */
const KEPT_TAGS = new Set([
  '#EXTM3U',
  '#EXT-X-VERSION',
  '#EXT-X-TARGETDURATION',
  '#EXT-X-MEDIA-SEQUENCE',
  '#EXT-X-DISCONTINUITY',
  '#EXT-X-DISCONTINUITY-SEQUENCE',
  '#EXT-X-PLAYLIST-TYPE',
  '#EXT-X-INDEPENDENT-SEGMENTS',
  '#EXT-X-PROGRAM-DATE-TIME',
  '#EXTINF',
  '#EXT-X-ENDLIST'
])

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

/** A tag line's name (`#EXTINF`) and what follows its first `:`. */
function tagOf(line: string): [string, string] {
  const colon = line.indexOf(':')
  return colon === -1 ? [line, ''] : [line.slice(0, colon), line.slice(colon + 1)]
}

/** An attribute list by name, split on the commas outside quoted strings; a repeated name keeps its last value. */
function attributes(list: string): Map<string, string> {
  const items: string[] = []
  let quoted = false
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '"') quoted = !quoted
    else if (list[i] === ',' && !quoted) {
      items.push(list.slice(start, i))
      start = i + 1
    }
  }
  items.push(list.slice(start))
  const out = new Map<string, string>()
  for (const item of items) {
    const equals = item.indexOf('=')
    if (equals !== -1) out.set(item.slice(0, equals).trim(), item.slice(equals + 1).trim())
  }
  return out
}

/** The text of a quoted-string attribute value; undefined when there is none. */
function unquote(value: string | undefined): string | undefined {
  return value !== undefined && value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : undefined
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
    const [tag, list] = tagOf(line)
    if (!line.startsWith('#')) {
      pieces.push(resolve(line, playlistUrl))
    } else if (line === '#EXT-X-PLAYLIST-TYPE:VOD' || line === '#EXT-X-ENDLIST') {
      vod = true
    } else if (line.startsWith('#EXT-X-STREAM-INF')) {
      throw new SourceError('That stream offers several qualities, which we cannot play yet.')
    } else if (tag === '#EXT-X-KEY') {
      const key = attributes(list)
      if (key.get('METHOD') !== 'NONE' || key.has('URI')) throw new SourceError('That stream is encrypted.')
    } else if (line.startsWith('#EXT-X-BYTERANGE')) {
      throw new SourceError('That stream uses byte ranges, which we cannot play.')
    } else if (tag === '#EXT-X-MAP') {
      const map = attributes(list)
      const uri = unquote(map.get('URI'))
      if (uri === undefined || map.has('BYTERANGE'))
        throw new SourceError('That stream uses byte ranges, which we cannot play.')
      pieces.push(resolve(uri, playlistUrl))
    }
    if (pieces.length > MAX_PIECES) throw new SourceError('That stream is too long.')
  }
  if (!vod) throw new SourceError('That stream is live, which we cannot play.')
  return { lines, pieces }
}

/**
 * The playlist as the player gets it: each piece's address replaced by `pieceUrl(n)`, the allow-listed tags kept,
 * EXT-X-MAP and EXT-X-KEY rebuilt with nothing of the upstream's, and every other tag dropped, so the only addresses
 * left are ours.
 */
export function rewriteHlsPlaylist(playlist: HlsPlaylist, pieceUrl: (n: number) => string): string {
  let n = 0
  const out: string[] = []
  for (const raw of playlist.lines) {
    const line = raw.trim()
    const [tag] = tagOf(line)
    if (line === '') out.push('')
    else if (!line.startsWith('#')) out.push(pieceUrl(n++))
    else if (tag === '#EXT-X-MAP') out.push(`#EXT-X-MAP:URI="${pieceUrl(n++)}"`)
    else if (tag === '#EXT-X-KEY') out.push('#EXT-X-KEY:METHOD=NONE')
    else if (KEPT_TAGS.has(tag)) out.push(line)
  }
  return out.join('\n')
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
