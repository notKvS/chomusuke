// Wikimedia Commons: freely licensed and public-domain recordings (classical performances, anthems, folk songs, early
// records). Search goes through the MediaWiki API; each file plays straight from Wikimedia's upload server.
import type { Paged, StreamAlbum, StreamPlugin, StreamResult } from './sdk'

const API = 'https://commons.wikimedia.org/w/api.php'
const PAGE_SIZE = 20

interface ImageInfo {
  url?: string
  mime?: string
  duration?: number
  extmetadata?: Record<string, { value?: string } | undefined>
}

interface Page {
  pageid?: number
  index?: number
  title?: string
  imageinfo?: ImageInfo[]
}

interface QueryAnswer {
  query?: { pages?: Record<string, Page> }
  continue?: { gsroffset?: number }
}

async function query(params: Record<string, string>): Promise<QueryAnswer> {
  const url = new URL(API)
  for (const [key, value] of Object.entries({
    action: 'query',
    format: 'json',
    prop: 'imageinfo',
    iiprop: 'url|mime|size|extmetadata',
    iiextmetadatafilter: 'Artist|DateTimeOriginal',
    ...params
  }))
    url.searchParams.set(key, value)
  const res = await fetch(url.toString())
  if (!res.ok) throw new Error(`Wikimedia Commons answered with an error (${res.status}).`)
  return (await res.json()) as QueryAnswer
}

/** extmetadata values are HTML, e.g. `<a href="…">Name</a>`. */
const plain = (html: string | undefined): string | undefined =>
  html
    ?.replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || undefined

/** "File:Some_Name.ogg" → "Some Name" */
export const nameOf = (title: string): string =>
  title
    .replace(/^File:/i, '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/_/g, ' ')
    .trim()

const extensionOf = (url: string): string => /\.([a-z0-9]{2,5})$/i.exec(new URL(url).pathname)?.[1] ?? ''

function details(page: Page) {
  const info = page.imageinfo?.[0]
  if (!page.pageid || !page.title || !info?.url) return undefined
  return {
    info: info as ImageInfo & { url: string },
    title: nameOf(page.title),
    artist: plain(info.extmetadata?.Artist?.value),
    year: /\b(1[89]\d\d|20\d\d)\b/.exec(plain(info.extmetadata?.DateTimeOriginal?.value) ?? '')?.[1]
  }
}

export default {
  async test() {
    const answer = await query({
      generator: 'search',
      gsrsearch: 'filetype:audio bach',
      gsrnamespace: '6',
      gsrlimit: '1'
    })
    if (!answer.query?.pages) throw new Error('Wikimedia Commons answered, but with nothing to play.')
    return true
  },

  async search({ query: text, page = 1 }): Promise<Paged<StreamResult>> {
    const answer = await query({
      generator: 'search',
      gsrsearch: `filetype:audio ${text}`,
      gsrnamespace: '6',
      gsrlimit: String(PAGE_SIZE),
      gsroffset: String((page - 1) * PAGE_SIZE)
    })
    // `pages` is keyed by page id; `index` keeps the search's ranking.
    const pages = Object.values(answer.query?.pages ?? {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    const results: StreamResult[] = []
    for (const page of pages) {
      const found = details(page)
      if (!found) continue
      results.push({
        id: String(page.pageid),
        kind: 'song',
        title: found.title,
        artist: found.artist,
        year: found.year,
        tags: [extensionOf(found.info.url).toUpperCase()].filter(Boolean)
      })
    }
    return { results, hasMore: answer.continue?.gsroffset !== undefined }
  },

  async open({ id }): Promise<StreamAlbum> {
    if (!/^\d+$/.test(id)) throw new Error('That isn’t a Wikimedia Commons file.')
    const answer = await query({ pageids: id })
    const found = details(answer.query?.pages?.[id] ?? {})
    if (!found) throw new Error('That file is no longer on Wikimedia Commons.')
    return {
      title: found.title,
      artist: found.artist,
      tracks: [
        {
          title: found.title,
          artist: found.artist,
          url: found.info.url,
          duration: found.info.duration ? Math.round(found.info.duration) : undefined,
          // Ogg files are reported as `application/ogg`; the app then goes by the file extension.
          mime: found.info.mime?.startsWith('audio/') ? found.info.mime : undefined,
          format: extensionOf(found.info.url).toUpperCase()
        }
      ]
    }
  }
} satisfies StreamPlugin
