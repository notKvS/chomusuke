import type { Album, LoadResult, SourceHints } from '../../shared/types.ts'
import { logger } from '../log.ts'
import { annotationsForTorrentUrl } from '../providers/archive.ts'
import { archiveJsonFetcher } from '../providers/build.ts'
import type { Playable } from '../providers/types.ts'
import { sanitizeSongRef } from '../song-ref.ts'
import { type ResolvedSong, SongResolver } from '../song-resolver.ts'
import { parseSource, SourceError } from '../source.ts'
import { fetchTorrentFile } from '../torrent-fetch.ts'
import type { CoreApi, CoreApiDeps } from './deps.ts'

const log = logger('ipc')

const MAX_HINT_LENGTH = 200

/** Title/artist hints from the renderer: trimmed, length-limited strings or nothing. */
export function sanitizeHints(raw: unknown): SourceHints {
  if (!raw || typeof raw !== 'object') return {}
  const pick = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_HINT_LENGTH) : undefined
  const { title, artist } = raw as Record<string, unknown>
  return { title: pick(title), artist: pick(artist) }
}

/** Runs an album load for the renderer, turning failures into a message it can show. */
export async function toResult(touch: CoreApiDeps['touchAlbum'], work: () => Promise<Album>): Promise<LoadResult> {
  try {
    const album = await work()
    // Every user-opened album counts as played: streamed albums played recently are evicted last.
    void touch(album.infoHash).catch(() => {})
    return { ok: true, album }
  } catch (err) {
    if (err instanceof SourceError) return { ok: false, error: err.message }
    log.error('unexpected load failure:', err)
    return { ok: false, error: 'Something went wrong while loading this album.' }
  }
}

/**
 * Opens what a provider found: its torrent (then adding its song details, titles and durations, if it has any), or
 * its http tracks.
 */
export async function playableToAlbum(
  sources: Pick<CoreApiDeps, 'torrents' | 'httpSource'>,
  playable: Playable
): Promise<Album> {
  if (playable.kind === 'http') {
    if (!sources.httpSource) throw new SourceError('This source can’t be played here.')
    return sources.httpSource.load(playable)
  }
  const { torrents } = sources
  const album = await torrents.load(playable.torrent, playable.hints)
  const info = await playable.annotations
  return (info && torrents.annotate(album.infoHash, info)) || album
}

/** Opening a magnet or torrent link, or a saved song. */
export function createSourcesApi(
  deps: Pick<CoreApiDeps, 'torrents' | 'httpSource' | 'registry' | 'touchAlbum'>
): Pick<CoreApi, 'loadSource' | 'openSong'> {
  const { torrents, touchAlbum } = deps
  // A saved song (a like, a playlist entry): from where it was saved, or else from whatever plugin can play it.
  const songs = new SongResolver(deps.registry, {
    magnet: (magnet, hints) => torrents.load(magnet, hints),
    playable: playable => playableToAlbum(deps, playable)
  })

  return {
    loadSource: (rawSource: unknown, rawHints?: unknown) =>
      toResult(touchAlbum, async () => {
        const source = parseSource(rawSource)
        const hints = sanitizeHints(rawHints)
        if (source.kind === 'magnet') return torrents.load(source.uri, hints)
        // Internet Archive items carry real song titles and durations in their tags; fetch them in parallel.
        const annotations = annotationsForTorrentUrl(source.url, archiveJsonFetcher)
        return playableToAlbum(deps, {
          kind: 'torrent',
          torrent: await fetchTorrentFile(source.url),
          hints,
          annotations
        })
      }),

    openSong: async (rawSong: unknown): Promise<LoadResult> => {
      const song = sanitizeSongRef(rawSong)
      if (!song) return { ok: false, error: 'That song can’t be opened.' }
      let resolved: ResolvedSong | undefined
      const result = await toResult(touchAlbum, async () => {
        resolved = await songs.resolve(song)
        return resolved.album
      })
      if (!result.ok || !resolved) return result
      return { ...result, startKey: resolved.startKey, ...(resolved.notice ? { notice: resolved.notice } : {}) }
    }
  }
}
