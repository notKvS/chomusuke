// YouTube Music charts: the weekly top 100 and the daily top music videos on YouTube, worldwide or for one country,
// read from YouTube Music's own charts page (the site's charts.youtube.com now asks for a captcha token). No account
// or key. It isn't a documented API, so it may change. Entries have no torrents: the app plays them by searching the
// providers.
// API: POST https://music.youtube.com/youtubei/v1/browse with a WEB_REMIX client context. The charts page
// ("FEmusic_charts", for the country in formData) lists the chart playlists; each playlist then holds the chart.

import { getJson } from './lib/torrent-kit.ts'
import type { ChartEntry, ChartPlugin, Options } from './sdk.ts'

const API = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false'
const SITE = 'YouTube Music charts'
const WEB_REMIX = { clientName: 'WEB_REMIX', clientVersion: '1.20260707.12.00', hl: 'en', gl: 'US' }

/** Keyed by the category ids in index.json; `prefix` starts the chart playlist's title. */
export const CHARTS: Record<string, { prefix: string }> = {
  'top-videos': { prefix: 'Top 100 Music Videos' },
  'daily-videos': { prefix: 'Daily Top Music Videos' }
}

/** The chart for a category; the old "top-songs" (YouTube Music has no songs chart any more) and unknown ids get the weekly videos. */
export const chartFor = (category: string): (typeof CHARTS)[string] => CHARTS[category] ?? CHARTS['top-videos']

/** Upper-case two-letter country, or "ZZ" (worldwide) if unset or invalid. */
export function country(options: Options): string {
  const value = typeof options.country === 'string' ? options.country.trim().toUpperCase() : ''
  return /^[A-Z]{2}$/.test(value) ? value : 'ZZ'
}

const record = (node: unknown): Record<string, unknown> | undefined =>
  typeof node === 'object' && node !== null ? (node as Record<string, unknown>) : undefined

/** Text of a `{ runs: [{ text }] }` node. */
const runsText = (node: unknown): string => {
  const runs = record(node)?.runs
  return Array.isArray(runs) ? runs.map(run => String(record(run)?.text ?? '')).join('') : ''
}

/** Every object under `node` with a `key` property, in document order (the layout nests deeply and varies). */
function findAll(node: unknown, key: string, found: unknown[] = [], depth = 0): unknown[] {
  const value = record(node)
  if (depth > 16 || !value) return found
  if (key in value) found.push(value[key])
  for (const child of Object.values(value)) findAll(child, key, found, depth + 1)
  return found
}

/** The playlists in the charts page's "Video charts" shelf. */
export function chartPlaylists(body: unknown): Array<{ title: string; browseId: string }> {
  const shelf = findAll(body, 'musicCarouselShelfRenderer').find(
    s => runsText(record(record(record(s)?.header)?.musicCarouselShelfBasicHeaderRenderer)?.title) === 'Video charts'
  )
  const contents = record(shelf)?.contents
  if (!Array.isArray(contents)) return []
  return contents.flatMap(item => {
    const row = record(record(item)?.musicTwoRowItemRenderer)
    const title = runsText(row?.title)
    const id = record(record(row?.navigationEndpoint)?.browseEndpoint)?.browseId
    return title && typeof id === 'string' && id.startsWith('VL') ? [{ title, browseId: id }] : []
  })
}

function countryName(cc: string): string {
  try {
    return new Intl.DisplayNames('en', { type: 'region' }).of(cc) ?? cc
  } catch {
    return cc
  }
}

/** The page's playlist for `chart`; the title carries the country ("Top 100 Music Videos India"). */
export function playlistFor(body: unknown, chart: (typeof CHARTS)[string], cc: string): { browseId: string } {
  const found = chartPlaylists(body).find(p => p.title.startsWith(chart.prefix))
  if (!found)
    throw new Error(`YouTube has no “${chart.prefix}” chart for ${cc === 'ZZ' ? 'the world' : countryName(cc)}.`)
  return found
}

const VIDEO_ID = /^[\w-]{11}$/

/** "Artist - Song (Official Music Video)" → "Song": video titles carry extras that release names don't. */
export function cleanVideoTitle(title: string, artist: string): string {
  let clean = title
    .replace(/\s*[([][^)\]]*\b(?:official|video|audio|lyrics?|visuali[sz]er|mv|m\/v)\b[^)\]]*[)\]]/gi, '')
    .replace(/\s*\|.*$/, '')
    .trim()
  const lead = artist.split(',')[0].trim().toLowerCase()
  const dash = /\s[-–—]\s/.exec(clean)
  if (dash && lead && clean.slice(0, dash.index).toLowerCase().includes(lead))
    clean = clean.slice(dash.index + dash[0].length).trim()
  return clean || title
}

/** The rows of a chart playlist: video title, then artist, as the two first columns. */
export function playlistEntries(body: unknown): ChartEntry[] {
  return findAll(body, 'musicResponsiveListItemRenderer').flatMap((row): ChartEntry[] => {
    const item = record(row)
    const columns = Array.isArray(item?.flexColumns) ? item.flexColumns : []
    const column = (i: number) => runsText(record(record(columns[i])?.musicResponsiveListItemFlexColumnRenderer)?.text)
    const raw = column(0).trim()
    const artist = column(1).trim()
    if (!raw || !artist) return []
    const id = record(item?.playlistItemData)?.videoId
    return [
      {
        kind: 'song',
        title: cleanVideoTitle(raw, artist),
        artist,
        artwork: typeof id === 'string' && VIDEO_ID.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined
      }
    ]
  })
}

function browse(body: Record<string, unknown>): Promise<unknown> {
  return getJson(API, SITE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Plugin-Origin': 'https://music.youtube.com' },
    body: JSON.stringify({ context: { client: WEB_REMIX }, ...body })
  })
}

async function fetchChart(chart: (typeof CHARTS)[string], cc: string): Promise<ChartEntry[]> {
  const page = await browse({ browseId: 'FEmusic_charts', formData: { selectedValues: [cc] } })
  const entries = playlistEntries(await browse({ browseId: playlistFor(page, chart, cc).browseId }))
  if (entries.length === 0) throw new Error(`${SITE} sent no chart — its format may have changed.`)
  return entries
}

const plugin: ChartPlugin = {
  async test({ options }) {
    await fetchChart(CHARTS['top-videos'], country(options))
    return true
  },

  async browse({ category, options }) {
    return fetchChart(chartFor(category), country(options))
  }
}

export default plugin
