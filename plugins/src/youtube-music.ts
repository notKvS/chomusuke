// YouTube Music: search through YouTube Music's own web API, and play a song's audio.
//
// Search and the first way of asking for audio go through youtubei.js (MIT), which speaks YouTube's internal API.
// Playing: YouTube's player API hands out plain audio links to some device apps without the proof-of-origin token
// that the website needs. This plugin asks as one of those ("identity"), in the order of IDENTITIES below, checks
// that the link really answers, and uses the first that does. YouTube can stop answering an identity like that at
// any time: when it does, change or add an entry in IDENTITIES (the notes next to each say what was seen last).
//
// The hand-made identities are worked out from the open-source clients that do the same (Metrolist and its
// innertubex library, yt-dlp, SpotiFLAC's Mornye extensions).
import { Innertube } from 'youtubei.js/web'
import type { StreamAlbum, StreamPlugin, StreamResult } from './sdk'

const MUSIC = 'https://music.youtube.com'
const MEGABYTE = 1024 * 1024
const PLAYER = `${MUSIC}/youtubei/v1/player?prettyPrint=false`

/** What a worker's fetch may not set itself; the host takes these under another name (see core/plugin-host/headers). */
const RENAMED = new Map([
  ['user-agent', 'X-Plugin-User-Agent'],
  ['origin', 'X-Plugin-Origin'],
  ['referer', 'X-Plugin-Referer']
])

/**
 * `fetch` for youtubei.js and for our own calls: the plugin host's fetch takes a URL and plain options, and wants
 * User-Agent, Origin and Referer asked for as `X-Plugin-*`.
 */
export async function sandboxFetch(input: Request | URL | string, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : undefined
  const headers = new Headers()
  new Headers(init?.headers ?? request?.headers).forEach((value, name) => {
    headers.set(RENAMED.get(name.toLowerCase()) ?? name, value)
  })
  const method = init?.method ?? request?.method
  const body =
    init?.body ?? (request && method !== 'GET' && method !== 'HEAD' ? await request.arrayBuffer() : undefined)
  return globalThis.fetch(request ? request.url : String(input), {
    method,
    headers,
    body,
    redirect: init?.redirect ?? request?.redirect,
    signal: init?.signal ?? request?.signal
  })
}

export function visitorFromServiceWorker(text: string): string | undefined {
  try {
    const value = JSON.parse(text.slice(text.indexOf('\n') + 1))?.[0]?.[2]?.[0]?.[0]?.[13]
    return typeof value === 'string' && value ? value : undefined
  } catch {
    return undefined
  }
}

export const visitorFromPage = (html: string): string | undefined =>
  /"(?:VISITOR_DATA|visitorData)"\s*:\s*"([^"]+)"/.exec(html)?.[1]

let visitorData: string | undefined

/** The visitor id of a real browser session: the hand-made identities get no link without one (a made-up id is refused). */
async function getVisitorData(): Promise<string> {
  if (visitorData) return visitorData
  const worker = await sandboxFetch('https://www.youtube.com/sw.js_data')
  if (worker.ok) visitorData = visitorFromServiceWorker(await worker.text())
  if (!visitorData) {
    const home = await sandboxFetch(`${MUSIC}/`)
    if (home.ok) visitorData = visitorFromPage(await home.text())
  }
  if (!visitorData) throw new Error('Couldn’t start a session with YouTube Music.')
  return visitorData
}

/** Thumbnails come small; Google's image hosts resize on request. */
const bigger = (url?: string): string | undefined => url?.replace(/=w\d+-h\d+/, '=w544-h544')

let session: Promise<Innertube> | undefined

/** One session, made without a login or YouTube's player script (nothing here needs deciphering), and reused. */
const getSession = (): Promise<Innertube> => {
  session ??= Innertube.create({
    fetch: sandboxFetch as typeof fetch,
    retrieve_player: false,
    generate_session_locally: true
  })
  return session
}

/** Runs `use` on the session; if that fails, on a fresh one, once. */
async function withSession<T>(use: (yt: Innertube) => Promise<T>): Promise<T> {
  try {
    return await use(await getSession())
  } catch {
    session = undefined
    return use(await getSession())
  }
}

interface Format {
  url?: string
  mimeType?: string
  bitrate?: number
}

/** The audio to play: a plain link (no `n` parameter, which would need deciphering), Opus before AAC, then bitrate. */
export function pickAudio(formats: Format[]): (Format & { url: string; mimeType: string }) | undefined {
  const usable = formats.filter(
    (f): f is Format & { url: string; mimeType: string } =>
      Boolean(f.url) && f.mimeType?.startsWith('audio/') === true && !/[?&]n=/.test(f.url ?? '')
  )
  const rank = (f: Format) => (f.mimeType?.includes('webm') ? 1_000_000_000 : 0) + (f.bitrate ?? 0)
  return usable.sort((a, b) => rank(b) - rank(a))[0]
}

interface Found {
  url: string
  mime: string
  /** Sent with the audio requests (only the few headers the app allows) */
  headers?: Record<string, string>
  details: { title?: string; author?: string; lengthSeconds?: number; thumbnail?: string }
}

/** One way of asking YouTube for a video's audio. Returns `undefined` for no link, or throws with YouTube's reason. */
export interface Identity {
  name: string
  attempt(videoId: string, signal: AbortSignal): Promise<Found | undefined>
}

interface PlayerClient {
  name: string
  id: string
  version: string
  /** More of the client's description: OS and device */
  details: Record<string, string>
  userAgent: string
}

interface PlayerAnswer {
  playabilityStatus?: { status?: string; reason?: string }
  streamingData?: { adaptiveFormats?: Format[] }
  videoDetails?: {
    title?: string
    author?: string
    lengthSeconds?: string
    thumbnail?: { thumbnails?: Array<{ url?: string }> }
  }
}

/** The IOS app's way: the one youtubei.js can use today without a JavaScript evaluator or a token. */
const ios: Identity = {
  name: 'IOS',
  async attempt(videoId) {
    const info = await withSession(yt => yt.getBasicInfo(videoId, { client: 'IOS' }))
    const formats = (info.streaming_data?.adaptive_formats ?? []).map(f => ({
      url: f.url,
      mimeType: f.mime_type,
      bitrate: f.bitrate
    }))
    const audio = pickAudio(formats)
    if (!audio) {
      if (info.playability_status?.reason) throw new Error(info.playability_status.reason)
      return undefined
    }
    const { title, author, duration, thumbnail } = info.basic_info
    return {
      url: audio.url,
      mime: audio.mimeType.split(';')[0],
      details: { title, author, lengthSeconds: duration, thumbnail: bigger(thumbnail?.at(-1)?.url) }
    }
  }
}

/** The visionOS app's way, asked for by hand. Rejects age-restricted and kids' videos. */
function visionOs(client: PlayerClient): Identity {
  return {
    name: `${client.name} ${client.version}`,
    async attempt(videoId, signal) {
      const visitor = await getVisitorData()
      const res = await sandboxFetch(PLAYER, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Format-Version': '1',
          'X-YouTube-Client-Name': client.id,
          'X-YouTube-Client-Version': client.version,
          'X-Goog-Visitor-Id': visitor,
          'User-Agent': client.userAgent,
          Origin: MUSIC,
          Referer: `${MUSIC}/`
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: client.name,
              clientVersion: client.version,
              ...client.details,
              gl: 'US',
              hl: 'en',
              visitorData: visitor
            },
            request: { internalExperimentFlags: [], useSsl: true },
            user: { lockedSafetyMode: false }
          },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        })
      })
      if (!res.ok) return undefined
      const answer = (await res.json()) as PlayerAnswer
      const audio = pickAudio(answer.streamingData?.adaptiveFormats ?? [])
      if (!audio) {
        if (answer.playabilityStatus?.reason) throw new Error(answer.playabilityStatus.reason)
        return undefined
      }
      const details = answer.videoDetails
      const length = Number(details?.lengthSeconds)
      return {
        url: audio.url,
        mime: audio.mimeType.split(';')[0],
        details: {
          title: details?.title,
          author: details?.author,
          lengthSeconds: Number.isFinite(length) && length > 0 ? length : undefined,
          thumbnail: bigger(details?.thumbnail?.thumbnails?.at(-1)?.url)
        }
      }
    }
  }
}

/** Ways to ask for audio, best first. */
export const IDENTITIES: Identity[] = [
  ios,
  // Seen working without a token, with direct links and no `n` parameter.
  visionOs({
    name: 'VISIONOS',
    id: '101',
    version: '0.1',
    details: {
      osName: 'VISION_OS',
      osVersion: '1.3',
      deviceMake: 'Apple',
      deviceModel: 'RealityDevice14,1',
      platform: 'MOBILE'
    },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
  }),
  // The newer version of the same client; may stall on a fresh session.
  visionOs({
    name: 'VISIONOS',
    id: '101',
    version: '1.02',
    details: { osName: 'visionOS', osVersion: '26.5.23O471', deviceMake: 'Apple', deviceModel: 'RealityDevice17,1' },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
  })
]

/** The first answer to `range` of the link, without its body. */
async function peek(url: string, headers: Record<string, string> | undefined, range: string): Promise<Response> {
  const res = await sandboxFetch(url, { headers: { ...headers, Range: range } })
  await res.body?.cancel()
  return res
}

/**
 * Does the link answer with audio? The first kilobyte tells. For a long file the last kilobyte too: YouTube serves
 * some links (seen with IOS, on music) for the first megabyte only and refuses every range beyond it, which would
 * stop the song there.
 */
export async function checkLink(url: string, headers?: Record<string, string>): Promise<boolean> {
  try {
    const res = await peek(url, headers, 'bytes=0-1023')
    const type = res.headers.get('content-type') ?? ''
    if (!((res.status === 200 || res.status === 206) && (type.startsWith('audio/') || type.startsWith('video/mp4'))))
      return false
    // The size is in the link (a sandboxed fetch can't read Content-Range).
    const size = Number(new URL(url).searchParams.get('clen'))
    if (res.status !== 206 || !(size > MEGABYTE)) return true
    return (await peek(url, headers, `bytes=${size - 1024}-${size - 1}`)).status === 206
  } catch {
    return false
  }
}

interface Budget {
  perAttemptMs: number
  totalMs: number
  maxAttempts: number
}

/** Runs `work` for at most `ms`. Its signal fires when the time is up, and the result is dropped even if it ignores that. */
function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const timeUp = new AbortController()
  const timer = setTimeout(() => timeUp.abort(), ms)
  return new Promise<T>((resolve, reject) => {
    timeUp.signal.addEventListener('abort', () => reject(new Error('YouTube didn’t answer in time.')))
    work(timeUp.signal).then(resolve, reject)
  }).finally(() => clearTimeout(timer))
}

/**
 * The first identity whose link passes `check`. Asking an identity gets `perAttemptMs`, and so does checking its
 * link; the lot gets `totalMs` and `maxAttempts` identities. The error is the last reason an attempt failed.
 */
export async function findPlayable(
  videoId: string,
  identities: Identity[],
  check: (url: string, headers?: Record<string, string>) => Promise<boolean>,
  budget: Budget = { perAttemptMs: 4000, totalMs: 15000, maxAttempts: 4 }
): Promise<Found> {
  const started = Date.now()
  const timeLeft = () => Math.min(budget.perAttemptMs, budget.totalMs - (Date.now() - started))
  let reason = 'YouTube gave no audio link for that video.'
  for (const identity of identities.slice(0, budget.maxAttempts)) {
    if (timeLeft() <= 0) break
    try {
      const found = await within(timeLeft(), signal => identity.attempt(videoId, signal))
      if (!found) {
        reason = `${identity.name} gave no audio link.`
      } else if (timeLeft() > 0 && (await within(timeLeft(), () => check(found.url, found.headers)))) {
        return found
      } else {
        reason = 'YouTube gave an audio link that doesn’t play.'
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(reason)
}

async function search(query: string): Promise<{ results: StreamResult[]; hasMore: boolean }> {
  const found = await withSession(yt => yt.music.search(query, { type: 'song' }))
  const results: StreamResult[] = []
  for (const item of found.songs?.contents ?? []) {
    if (!item.id || !item.title) continue
    const artists = item.artists?.map(artist => artist.name).join(', ')
    const largest = [...item.thumbnails].sort((a, b) => b.width - a.width)[0]
    results.push({ id: item.id, title: item.title, artist: artists || undefined, artwork: bigger(largest?.url) })
  }
  return { results, hasMore: false }
}

export default {
  async test() {
    const { results } = await search('music')
    if (results.length === 0) throw new Error('YouTube Music answered, but with no songs.')
    return true
  },

  search: ({ query }) => search(query),

  async open({ id }): Promise<StreamAlbum> {
    const { url, mime, headers, details } = await findPlayable(id, IDENTITIES, checkLink)
    const title = details.title ?? 'YouTube video'
    const artist = details.author?.replace(/ - Topic$/, '')
    return {
      title,
      artist,
      artwork: details.thumbnail,
      tracks: [
        {
          title,
          artist,
          url,
          headers,
          duration: details.lengthSeconds,
          mime,
          format: mime.includes('webm') ? 'OPUS' : 'M4A'
        }
      ]
    }
  }
} satisfies StreamPlugin
