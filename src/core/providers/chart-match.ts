// Finding a chart entry (an album or song from a public chart) among torrent search results, and the song inside
// the torrent once it has loaded. Release names are messy ("Artist - Album (2024) [FLAC 24-96]"), so matching
// works on normalised words: every artist and title word should be in the release name, spelled the same or nearly,
// extra words cost a little, and karaoke/tribute/cover releases are skipped unless the chart entry itself is one.
// Each match gets a confidence: a sure match beats a close one, a close one a loose one, and peers decide within.

import { normalizeText, songFingerprint, stripReleaseInfo } from '../../shared/fingerprint.ts'
import type { ProviderAlbum } from './types.ts'

export interface ChartWanted {
  kind: 'album' | 'song'
  /** Album title, or the song title for songs */
  title: string
  artist: string
  /** Songs only: the album it's on, when the chart says */
  album?: string
}

/** A chart entry as a provider album's locator (`ProviderAlbum.ref`). */
export const chartRef = ({ kind, title, artist, album }: ChartWanted): string =>
  JSON.stringify({ kind, title, artist, album })

/** The chart entry a locator made by {@link chartRef} stands for; undefined when it isn't one. */
export function wantedFromRef(ref: string): ChartWanted | undefined {
  try {
    const parsed = JSON.parse(ref) as Record<string, unknown>
    if (typeof parsed.title !== 'string' || typeof parsed.artist !== 'string') return undefined
    return {
      kind: parsed.kind === 'song' ? 'song' : 'album',
      title: parsed.title,
      artist: parsed.artist,
      album: typeof parsed.album === 'string' ? parsed.album : undefined
    }
  } catch {
    return undefined
  }
}

const MAX_QUERIES = 3
const MAX_QUERY_LENGTH = 200
const MIN_TITLE_COVERAGE = 0.75

/** Match confidence (0–1) tiers: a release from a higher tier always wins, whatever its peers. */
export const SURE_MATCH = 0.97
export const CLOSE_MATCH = 0.85
const MIN_MATCH = 0.7
/** A song inside an album named in the chart, or in the artist's discography: the song still has to be found in it. */
const IN_ALBUM = 0.9
const IN_COLLECTION = 0.75
/** Credited to another of the chart's artists, not its lead one. */
const OTHER_ARTIST = 0.9

/** Store suffixes on chart titles ("Song - Single", "Album - EP") that release names don't carry. */
const STORE_SUFFIX = /\s+[-–—]\s+(?:single|ep)\s*$/i
/** `(From "Film")` on soundtrack songs: one service adds it and another leaves it out. */
const SOUNDTRACK_TAG = /\s*[([]\s*from\s[^)\]]*[)\]]/gi
/** Between the artists of one credit: "A, B & C", "A feat. B". */
const CREDIT_SEPARATOR = /\s*(?:,|&|\s\+\s|\band\s|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s|\bx\s|\bwith\s|\bvs\.?\s)\s*/i
/** Releases of other people performing the music. */
const KNOCKOFF = new Set([
  'karaoke',
  'tribute',
  'cover',
  'covers',
  'instrumental',
  'instrumentals',
  'lullaby',
  'lullabies',
  'acapella',
  'ringtone',
  'ringtones',
  'nightcore',
  'sped',
  'slowed'
])
/** Words in release names that say nothing about which music it is. */
const NOISE = new Set(
  'the a an and of from feat ft featuring with discography anthology complete greatest hits best flac mp3 aac alac ogg opus wav kbps v0 web webrip cd vinyl lossless hires hi res bit khz album deluxe edition expanded remaster remastered explicit clean single ep va various artists'.split(
    ' '
  )
)
/** Another recording of the same song: still it, but not the one on the chart. */
const VERSION = new Set(
  'remix remixed mix edit flip bootleg vip live acoustic unplugged reprise lofi mashup rework extended demo orchestral sessions'.split(
    ' '
  )
)
/** Asides in a title, which say less about which song it is: "(From …)", "[Remix]", " - Live at Wembley", " | Film". */
const ASIDE = /\s*[([{][^)\]}]*[)\]}]|\s+[-–—|]\s+.*$/g
/** Little joining words, in a few languages, that one listing of a title has and another drops. */
const JOINING = new Set('the a an and of e o y de la el le les des du der die das und et'.split(' '))
const COLLECTION = /\b(?:discography|anthology|complete albums|greatest hits|the best of)\b/

/** Normalised words; apostrophes join ("Taylor's" = "Taylors"). */
const words = (text: string): string[] =>
  normalizeText(text.replace(/['’ʼ`]/g, ''))
    .replace(/\b(?:ao|en) vivo\b/g, 'live')
    .replace(/\brmx\b/g, 'remix')
    .split(' ')
    .filter(Boolean)

const cleanTitle = (text: string): string =>
  stripReleaseInfo(text.replace(STORE_SUFFIX, '').replace(SOUNDTRACK_TAG, '')).trim()

/** One spelling of a transliterated word: "Aashish" = "Ashish", "Dilnasheen" = "Dilnashin", "Zindagi" = "Jindagi". */
const fold = (word: string): string =>
  word
    .replace(/ph/g, 'f')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/(.)\1+/g, '$1')

/** Whether two words are at most one edit apart: a letter added, dropped, changed, or two neighbours swapped. */
function oneEditApart(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length === b.length) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return short.slice(i) === long.slice(i + 1)
}

/**
 * How alike two words are: 1 the same, 0.9 the same spelled another way, 0.8 one letter off. Words under four letters
 * must be the same ("me" isn't "my"), and one letter off needs five ("night" ≈ "nigth", but "love" isn't "live").
 */
export function wordSimilarity(a: string, b: string): number {
  if (a === b) return 1
  if (Math.min(a.length, b.length) < 4) return 0
  const [foldedA, foldedB] = [fold(a), fold(b)]
  if (foldedA === foldedB) return 0.9
  return Math.min(foldedA.length, foldedB.length) >= 5 && oneEditApart(foldedA, foldedB) ? 0.8 : 0
}

const bestSimilarity = (word: string, pool: readonly string[]): number =>
  pool.reduce((best, other) => Math.max(best, wordSimilarity(word, other)), 0)

const withJoined = (list: readonly string[]): string[] => [...list, ...list.slice(1).map((word, i) => list[i] + word)]

/**
 * The share of `wanted` words in a title (spelling variants count a little less, joined words too: "Sachin Jigar" =
 * "SachinJigar"). Words only in its asides count half: "Echo" isn't "Kagaribito - Mizuiro Echo". Each word found
 * answers one wanted word: "To To" isn't in "Age to Love".
 */
function recall(wanted: readonly string[], found: readonly string[], asides: readonly string[] = []): number {
  if (wanted.length === 0) return 0
  const pools = [withJoined(found), withJoined(asides)]
  let sum = 0
  for (const word of wanted) {
    for (const [index, pool] of pools.entries()) {
      const scores = pool.map(other => wordSimilarity(word, other))
      const best = scores.indexOf(Math.max(0, ...scores))
      if (best < 0 || scores[best] === 0) continue
      sum += index === 0 ? scores[best] : scores[best] / 2
      pool.splice(best, 1)
      break
    }
  }
  return sum / wanted.length
}

/** A title's own words and its asides' words. */
function splitAsides(title: string): [main: string[], asides: string[]] {
  const main = words(title.replace(ASIDE, ' '))
  return main.length > 0 ? [main, words((title.match(ASIDE) ?? []).join(' '))] : [words(title), []]
}

/** The first of several credited artists: "Lady Gaga & Bruno Mars" → "Lady Gaga". Only used to widen searches. */
export function primaryArtist(artist: string): string {
  return artist.split(/\s*(?:,|&|\s\+\s|\bfeat\.?\s|\bft\.?\s|\bfeaturing\s|\bx\s|\bwith\s)\s*/i)[0]?.trim() || artist
}

/** Words that join or decorate artist names ("The Weeknd", "A & B", "feat."), not part of who it is. */
const ARTIST_FILLER = new Set(['the', 'a', 'an', 'and', 'of', 'feat', 'ft', 'featuring', 'with', 'x', 'vs'])

/** An artist credit's meaningful words; "The The" keeps its words rather than becoming nothing. */
function artistWords(text: string): string[] {
  const all = words(text)
  const meaningful = all.filter(word => !ARTIST_FILLER.has(word))
  return meaningful.length > 0 ? meaningful : all
}

interface Credit {
  /** Every word of every credited artist, guests included */
  all: Set<string>
  /** The first credited artist's words: a release must name them in full */
  lead: string[]
  /** The other credited artists' words, one list per artist */
  others: string[][]
}

const creditNames = (credit: string): string[][] =>
  credit
    .split(CREDIT_SEPARATOR)
    .map(name => artistWords(stripReleaseInfo(name)))
    .filter(name => name.length > 0)

function creditOf(artist: string): Credit {
  const [lead = [], ...others] = creditNames(artist)
  return { all: new Set(artistWords(artist)), lead: lead.length > 0 ? lead : artistWords(artist), others }
}

/** How alike two artist names are, 0–1: "Aashish Yadav" ≈ "Ashish Yadav", "A R Rahman" = "AR Rahman". */
function nameSimilarity(a: string[], b: string[]): number {
  // A number beside a name ("Aiobahn +81") doesn't make it someone else.
  const named = (name: string[]) => (name.some(word => !/^\d+$/.test(word)) ? name.filter(w => !/^\d+$/.test(w)) : name)
  ;[a, b] = [named(a), named(b)]
  const [joinedA, joinedB] = [a.join(''), b.join('')]
  if (joinedA === joinedB) return 1
  const byWord = a.length === b.length ? a.reduce((product, word, i) => product * wordSimilarity(word, b[i]), 1) : 0
  return Math.max(byWord, wordSimilarity(joinedA, joinedB))
}

/** Who a release is by: its artist field, or either side of "A - B" (names come both ways round). */
function releaseArtists(release: ProviderAlbum): string[] {
  if (release.artist) return [release.artist]
  const dash = /\s[-–—]\s/.exec(release.title)
  if (!dash) return []
  return [release.title.slice(0, dash.index), release.title.slice(dash.index + dash[0].length)]
}

/**
 * How sure it is that a release is by the credited artist, 0–1. Its named artist must be the lead artist, with nobody
 * else ("Paul Simon" isn't "Simon & Garfunkel", "Bonnie Tyler" isn't "Tyler, The Creator") other than co-credited
 * ones. Streaming services credit everyone on a song (guests, composers) where a chart names fewer, so a credit of
 * several artists also passes when one of them is the lead artist, or, a little less surely, another of the chart's
 * artists. Without a named artist, the lead artist's words must all be somewhere in the name.
 */
function artistConfidence(credit: Credit, release: ProviderAlbum, nameWords: string[]): number {
  const named = releaseArtists(release)
  if (named.length === 0) return credit.lead.reduce((product, word) => product * bestSimilarity(word, nameWords), 1)
  let best = 0
  for (const side of named) {
    const whole = artistWords(stripReleaseInfo(side))
    if (whole.length > 0 && whole.every(word => credit.all.has(word)) && credit.lead.every(w => whole.includes(w)))
      return 1
    for (const name of creditNames(side)) {
      const other = credit.others.reduce((most, artist) => Math.max(most, nameSimilarity(artist, name)), 0)
      best = Math.max(best, nameSimilarity(credit.lead, name), other * OTHER_ARTIST)
    }
  }
  return best
}

/** Search terms to try, most specific first: artist + title, then the album (songs), then the first artist only. */
export function chartQueries(wanted: ChartWanted): string[] {
  const artist = wanted.artist.trim()
  const lead = primaryArtist(artist)
  const title = cleanTitle(wanted.title)
  const album = wanted.album ? cleanTitle(wanted.album) : ''
  const candidates =
    wanted.kind === 'album'
      ? [`${artist} ${title}`, `${lead} ${title}`]
      : [`${artist} ${title}`, album && `${lead} ${album}`, `${lead} ${title}`]
  const seen = new Set<string>()
  const queries: string[] = []
  for (const candidate of candidates) {
    const query = (candidate || '')
      .replace(/[^\p{L}\p{M}\p{N}'&]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, MAX_QUERY_LENGTH)
    const key = words(query).join(' ')
    if (!key || seen.has(key)) continue
    seen.add(key)
    queries.push(query)
  }
  return queries.slice(0, MAX_QUERIES)
}

export interface ReleaseMatch {
  /** How sure it is that the release is the chart entry: 1 when every word matches and nothing else is in the way */
  confidence: number
  /** Orders releases of the same tier: confidence, then peers */
  score: number
}

/**
 * How well a release matches a chart entry, or undefined when it doesn't: wrong artist or title, a karaoke/tribute/
 * cover release, or a dead torrent. Spelling variants, a missing title word, extra words and other recordings (a
 * remix, a live take) lower the confidence instead of ruling the release out.
 */
export function matchRelease(wanted: ChartWanted, release: ProviderAlbum): ReleaseMatch | undefined {
  if (release.seeders === 0) return undefined
  const found = words(`${release.artist ?? ''} ${release.title}`)

  const credit = creditOf(wanted.artist)
  const [chartMain, chartAsides] = splitAsides(cleanTitle(wanted.title))
  const titleWords = [...chartMain, ...chartAsides]
  // "(Live)" on the chart: a release without it is still the song, another recording of it.
  const essential = (list: string[]) => list.filter(word => !VERSION.has(word) && !JOINING.has(word))
  const chartVersions = titleWords.filter(word => VERSION.has(word))
  const albumWords = wanted.album ? words(cleanTitle(wanted.album)) : []
  const wantedWords = [...words(wanted.artist), ...words(wanted.title), ...albumWords]
  if (found.some(word => KNOCKOFF.has(word) && !wantedWords.includes(word))) return undefined
  if (/\btype beat\b/.test(found.join(' '))) return undefined
  const artist = artistConfidence(credit, release, found)
  if (artist === 0) return undefined

  // A song's title is looked for in its title ("Agust D - People Pt.2" isn't the album "D-2"); a torrent's whole name
  // is. Uploads often repeat the artist: "BTS - Outro: Wings" is the song "Outro: Wings".
  const credited = new Set(words(release.artist ?? ''))
  const named = stripReleaseInfo(release.title).replace(/^(.+?)\s[-–—]\s/, (prefix, who: string) =>
    words(who).every(word => credited.has(word) || credit.all.has(word)) ? '' : prefix
  )
  const [releaseMain, releaseAsides] = release.artist ? splitAsides(named) : [found, []]
  const releaseWords = [...releaseMain, ...releaseAsides]

  const mainWanted = essential(chartMain).length > 0 ? essential(chartMain) : chartMain
  let title = recall(mainWanted, releaseMain, releaseAsides)
  if (title < MIN_TITLE_COVERAGE) {
    if (wanted.kind !== 'song') return undefined
    // The song is usually inside an album torrent: the album's name, or the artist's discography, will do.
    const album = recall(albumWords, releaseWords)
    if (album >= MIN_TITLE_COVERAGE) title = album * IN_ALBUM
    else if (COLLECTION.test(found.join(' '))) title = IN_COLLECTION
    else return undefined
  }
  // The chart's own asides ("(Female Version)", "(Taylor's Version)") missing: likely another recording.
  const asidesWanted = essential(chartAsides)
  const asidesMissing = asidesWanted.length > 0 && recall(asidesWanted, releaseWords) < MIN_TITLE_COVERAGE

  // A streaming service's artist list is vetted above, so extra words count in its title only: little in an aside,
  // more in the title itself. A torrent's whole name counts.
  const isExtra = (word: string) =>
    !NOISE.has(word) && !/^\d+$/.test(word) && !credited.has(word) && bestSimilarity(word, wantedWords) === 0
  const main = releaseMain.filter(isExtra)
  const asides = releaseAsides.filter(isExtra)
  const versions =
    [...main, ...asides].filter(word => VERSION.has(word)).length +
    chartVersions.filter(word => !found.includes(word)).length +
    (asidesMissing ? 1 : 0)
  // An extra word costs more in a short title ("Bad Blood" for "Bad") than in a long one.
  const mainExtra = main.filter(word => !VERSION.has(word)).length
  // A song title that is mostly other words is another song ("Me to You, You to Me" isn't "To To").
  if (release.artist && mainExtra > titleWords.length) return undefined
  const others =
    (0.3 * mainExtra) / (titleWords.length + mainExtra) + asides.filter(w => !VERSION.has(w)).length * 0.005
  const confidence = title * artist - versions * 0.1 - Math.min(others, 0.2)
  if (confidence < MIN_MATCH) return undefined
  // Peers make playback start fast; unknown counts (web-seeded archives) get a modest bonus.
  const seeding = release.seeders === undefined ? 8 : Math.min(Math.log2(release.seeders + 1) * 5, 40)
  return { confidence, score: confidence * 100 + seeding }
}

export const scoreRelease = (wanted: ChartWanted, release: ProviderAlbum): number | undefined =>
  matchRelease(wanted, release)?.score

const tier = (confidence: number): number => (confidence >= SURE_MATCH ? 2 : confidence >= CLOSE_MATCH ? 1 : 0)

/** The releases that match, best first: sure matches, then close ones, then loose ones; by score within each. */
export function rankReleases<T extends { album: ProviderAlbum }>(
  wanted: ChartWanted,
  candidates: T[]
): Array<T & { confidence: number }> {
  return candidates
    .flatMap(candidate => {
      const match = matchRelease(wanted, candidate.album)
      return match ? [{ candidate, ...match }] : []
    })
    .sort((a, b) => tier(b.confidence) - tier(a.confidence) || b.score - a.score)
    .map(({ candidate, confidence }) => ({ ...candidate, confidence }))
}

const titlePart = (fingerprint: string | undefined): string | undefined => fingerprint?.split('|')[1]

/**
 * The key of the track that is the wanted song: same title (ignoring track numbers, edition tags, guests and an
 * "Artist - " prefix), otherwise the shortest title that contains it.
 */
export function findTrack(
  tracks: ReadonlyArray<{ key: string; title: string; artist?: string }>,
  song: { title: string; artist?: string }
): string | undefined {
  const target =
    titlePart(songFingerprint(cleanTitle(song.title), song.artist || 'unknown')) ?? normalizeText(song.title)
  if (!target) return undefined
  const credit = song.artist ? creditOf(song.artist) : undefined
  // A track tagged with someone else entirely (a compilation, a split release) isn't the song.
  const byOther = (track: { artist?: string }) =>
    credit !== undefined && track.artist !== undefined && !artistWords(track.artist).some(w => credit.all.has(w))
  const titles = tracks
    .filter(track => !byOther(track))
    .map(track => ({
      key: track.key,
      names: [songFingerprint(track.title, track.artist ?? song.artist), songFingerprint(track.title)]
        .map(titlePart)
        .filter((name): name is string => Boolean(name))
    }))
  const exact = titles.find(track => track.names.includes(target))
  if (exact) return exact.key
  if (target.length < 3) return undefined
  const containing = titles
    .flatMap(track =>
      track.names.filter(name => ` ${name} `.includes(` ${target} `)).map(name => ({ key: track.key, name }))
    )
    .sort((a, b) => a.name.length - b.name.length)
  return containing[0]?.key
}
