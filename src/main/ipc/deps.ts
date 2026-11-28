import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { ArtistLookup } from '../../core/genres.ts'
import type { PlayHistory } from '../../core/history.ts'
import type { PlaylistStore } from '../../core/playlists.ts'
import type { PluginManifest } from '../../core/plugin-host/manifest.ts'
import type { ProviderRegistry } from '../../core/providers/registry.ts'
import type { ProviderSettingsStore } from '../../core/providers/settings.ts'
import type { RatingsStore } from '../../core/ratings.ts'
import type { SimilarSongs } from '../../core/similar.ts'
import type { DiscordPresence } from '../discord.ts'
import type { TorrentEngine } from '../engine.ts'
import type { HttpSource } from '../http-source.ts'
import type { PluginHost } from '../plugin-host/host.ts'
import type { SeedLibrary } from '../seeding.ts'
import type { Updater } from '../updater.ts'

/**
 * What the IPC handlers work with, passed to each area's `register`. Every handler must call
 * `assertTrustedSender(event)` before it does anything else.
 */
export interface IpcDeps {
  assertTrustedSender: (event: IpcMainInvokeEvent) => void
  /** The player window: null before it opens and after it closes, so read it when a handler runs. */
  mainWindow: () => BrowserWindow | null
  torrents: TorrentEngine
  /** Plays albums whose tracks are plain https audio files (stream plugins). */
  httpSource: HttpSource
  registry: ProviderRegistry
  settings: ProviderSettingsStore
  library: SeedLibrary
  ratings: RatingsStore
  playlists: PlaylistStore
  /** What was played lately. */
  history: PlayHistory
  /** An artist's MusicBrainz id and the kinds of music they make. */
  artistInfo: ArtistLookup
  /** Songs by artists like one (by MusicBrainz id), from ListenBrainz. */
  similarSongs: SimilarSongs
  /** The Discord status; follows the `discordStatus` sharing setting. */
  presence: DiscordPresence
  /** The sandbox for an installed plugin, reused while its code is unchanged. */
  pluginRuntime: (manifest: PluginManifest, code: string, codeSha256: string) => PluginHost
  /** Tears down the sandboxes of plugins that are no longer enabled. */
  disposeUnusedHosts: (activeIds: Set<string>) => void
  /** Updates from GitHub releases. */
  updater: Updater
}
