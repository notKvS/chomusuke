// KHInsider: video game and anime soundtracks, many in FLAC. KHInsider itself is an HTML site behind bot checks,
// so this goes through khinsider.squid.wtf, a community JSON front end for it (the one the khi-explorer client uses).
// Search finds albums; opening one asks the front end for each track's file, which KHInsider serves from
// vgmtreasurechest.com.
import type { StreamAlbum, StreamPlugin, StreamResult, StreamTrack } from './sdk'

const API = 'https://khinsider.squid.wtf/api'
const SITE = 'https://downloads.khinsider.com'
/** Each track needs its own request; this many run at once. */
const PARALLEL = 6

interface KhiSearch {
  items?: Array<{ id?: string; url?: string; title?: string; icon?: string }>
}

interface KhiAlbum {
  name?: string
  primaryArtist?: string
  albumArtist?: string
  composers?: string[]
  coverUrl?: string
  tracks?: Array<{ url?: string; title?: string; duration?: string }>
}

interface KhiFile {
  flac?: string
  mp3?: string
  directUrl?: string
}

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  const url = new URL(`${API}${path}`)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const res = await fetch(url.toString())
  if (!res.ok) throw new Error(`The KHInsider front end answered with an error (${res.status}).`)
  return (await res.json()) as T
}

/** "3:25" or "1:02:03" → seconds */
export function seconds(text: string | undefined): number | undefined {
  if (!text || !/^\d+(:\d{1,2}){1,2}$/.test(text.trim())) return undefined
  return text
    .trim()
    .split(':')
    .reduce((total, part) => total * 60 + Number(part), 0)
}

/** The FLAC file when there is one, else the MP3. */
export function pickFile(file: KhiFile): { url: string; flac: boolean } | undefined {
  if (file.flac) return { url: file.flac, flac: true }
  if (file.directUrl && /\.flac(\?|$)/i.test(file.directUrl)) return { url: file.directUrl, flac: true }
  const mp3 = file.mp3 ?? file.directUrl
  return mp3 ? { url: mp3, flac: false } : undefined
}

/** Runs `work` over `items`, at most `limit` at a time, keeping the order. */
async function mapLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      out[index] = await work(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

export default {
  async test() {
    const found = await get<KhiSearch>('/search', { q: 'zelda' })
    if (!found.items?.length) throw new Error('The KHInsider front end answered, but found nothing.')
    return true
  },

  async search({ query }) {
    const found = await get<KhiSearch>('/search', { q: query })
    const results: StreamResult[] = []
    for (const item of found.items ?? []) {
      const id = item.url ?? (item.id ? `${SITE}${item.id}` : undefined)
      if (!id || !item.title) continue
      results.push({ id, kind: 'album', title: item.title, artwork: item.icon })
    }
    return results
  },

  async open({ id }): Promise<StreamAlbum> {
    const album = await get<KhiAlbum>('/album', { url: id })
    const artist = album.primaryArtist || album.albumArtist || album.composers?.join(', ') || undefined
    const rows = (album.tracks ?? []).filter(row => row.url && row.title)
    const tracks = await mapLimited(rows, PARALLEL, async (row): Promise<StreamTrack | undefined> => {
      // One missing file shouldn't lose the whole album.
      const file = await get<KhiFile>('/resolve', { url: row.url as string })
        .then(pickFile)
        .catch(() => undefined)
      if (!file) return undefined
      return {
        title: row.title as string,
        artist,
        url: file.url,
        duration: seconds(row.duration),
        mime: file.flac ? 'audio/flac' : 'audio/mpeg',
        format: file.flac ? 'FLAC' : 'MP3'
      }
    })
    return {
      title: album.name,
      artist,
      artwork: album.coverUrl,
      tracks: tracks.filter((t): t is StreamTrack => t !== undefined)
    }
  }
} satisfies StreamPlugin
