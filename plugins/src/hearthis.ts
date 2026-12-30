// HearThis.at: DJ mixes, live sets and tracks from independent artists, with a free API that needs no key.
// A track's `stream_url` carries a short token, so `open` asks for the track again rather than reusing a search row.
import type { Paged, StreamAlbum, StreamPlugin, StreamResult } from './sdk'

const API = 'https://api-v2.hearthis.at'
const PAGE_SIZE = 20

interface HtTrack {
  id?: string
  title?: string
  permalink?: string
  duration?: string | number
  genre?: string
  release_date?: string
  stream_url?: string
  artwork_url?: string
  thumb?: string
  user?: { permalink?: string; username?: string }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`)
  if (!res.ok) throw new Error(`HearThis.at answered with an error (${res.status}).`)
  return (await res.json()) as T
}

/** `user/track`, the address the API gives each track. */
const idOf = (track: HtTrack): string | undefined =>
  track.user?.permalink && track.permalink ? `${track.user.permalink}/${track.permalink}` : undefined

function toResult(track: HtTrack): StreamResult | undefined {
  const id = idOf(track)
  if (!id || !track.title || !track.stream_url) return undefined
  return {
    id,
    kind: 'song',
    title: track.title,
    artist: track.user?.username,
    year: track.release_date?.slice(0, 4),
    artwork: track.artwork_url ?? track.thumb,
    tags: track.genre ? [track.genre.slice(0, 12)] : undefined
  }
}

const page = (tracks: HtTrack[] | unknown): Paged<StreamResult> => {
  const list = Array.isArray(tracks) ? (tracks as HtTrack[]) : []
  return {
    results: list.map(toResult).filter((r): r is StreamResult => r !== undefined),
    hasMore: list.length >= PAGE_SIZE
  }
}

export default {
  async test() {
    const found = await get<HtTrack[]>('/feed/?type=popular&page=1&count=1')
    if (!Array.isArray(found) || found.length === 0) throw new Error('HearThis.at answered, but with nothing to play.')
    return true
  },

  async search({ query, page: pageNumber = 1 }) {
    return page(await get(`/search/?t=${encodeURIComponent(query)}&page=${pageNumber}&count=${PAGE_SIZE}`))
  },

  async browse({ category, page: pageNumber = 1 }) {
    const type = category === 'new' ? 'new' : 'popular'
    return page(await get(`/feed/?type=${type}&page=${pageNumber}&count=${PAGE_SIZE}`))
  },

  async open({ id }): Promise<StreamAlbum> {
    const path = id
      .split('/')
      .map(part => encodeURIComponent(part))
      .join('/')
    const track = await get<HtTrack>(`/${path}/`)
    if (!track?.title || !track.stream_url) throw new Error('That track is no longer on HearThis.at.')
    const artwork = track.artwork_url ?? track.thumb
    return {
      title: track.title,
      artist: track.user?.username,
      artwork,
      tracks: [
        {
          title: track.title,
          artist: track.user?.username,
          // Redirects to a stream server that serves the MP3.
          url: track.stream_url,
          duration: Number(track.duration) || undefined,
          mime: 'audio/mpeg',
          format: 'MP3'
        }
      ]
    }
  }
} satisfies StreamPlugin
