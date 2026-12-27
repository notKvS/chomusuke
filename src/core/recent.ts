import type { RecentAlbum } from '../shared/types.ts'
import { readJsonFile, writeJsonFile } from './json-file.ts'
import { isRecord, sanitizeSongRef, text } from './song-ref.ts'

/** The albums opened lately, kept in `<userData>/recent.json` so Home's "Listen again" survives a restart. */

const MAX_ALBUMS = 24
const FILE_VERSION = 1

/** Only https covers are kept: the loopback URL of a torrent's own image is gone after a restart. */
function cover(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    return new URL(value).protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

export function sanitizeRecent(raw: unknown): RecentAlbum | undefined {
  if (!isRecord(raw)) return undefined
  const song = sanitizeSongRef(raw.song)
  const title = text(raw.title, 300)
  if (!song || !title) return undefined
  return { song, title, artist: text(raw.artist, 200), coverUrl: cover(raw.coverUrl), single: raw.single === true }
}

/** Newest first, one entry per album; written after every change. */
export class RecentAlbums {
  private readonly file: string
  private albums: RecentAlbum[] = []

  constructor(file: string) {
    this.file = file
  }

  async load(): Promise<void> {
    const raw = await readJsonFile(this.file)
    const list = isRecord(raw) && Array.isArray(raw.albums) ? raw.albums : []
    this.albums = list
      .map(sanitizeRecent)
      .filter((album): album is RecentAlbum => album !== undefined)
      .slice(0, MAX_ALBUMS)
  }

  list(): RecentAlbum[] {
    return this.albums
  }

  /** Puts the album first; opening it again moves it back to the front. */
  async remember(raw: unknown): Promise<void> {
    const album = sanitizeRecent(raw)
    if (!album) return
    this.albums = [album, ...this.albums.filter(a => a.song.infoHash !== album.song.infoHash)].slice(0, MAX_ALBUMS)
    await this.persist()
  }

  async clear(): Promise<void> {
    this.albums = []
    await this.persist()
  }

  private async persist(): Promise<void> {
    await writeJsonFile(this.file, JSON.stringify({ version: FILE_VERSION, albums: this.albums }))
  }
}
