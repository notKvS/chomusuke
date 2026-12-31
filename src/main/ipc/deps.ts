import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { CoreApi } from '../../core/api/deps.ts'
import type { PlaylistStore } from '../../core/playlists.ts'
import type { PluginManifest } from '../../core/plugin-host/manifest.ts'
import type { ProviderSettingsStore } from '../../core/providers/settings.ts'
import type { RatingsStore } from '../../core/ratings.ts'
import type { AutoBackup } from '../auto-backup.ts'
import type { DiscordPresence } from '../discord.ts'
import type { TorrentEngine } from '../engine.ts'
import type { PluginHost } from '../plugin-host/host.ts'
import type { SeedLibrary } from '../seeding.ts'
import type { AppTray } from '../tray.ts'
import type { Updater } from '../updater.ts'

/**
 * What the IPC handlers work with, passed to each area's `register`. Every handler must call
 * `assertTrustedSender(event)` before it does anything else.
 */
export interface IpcDeps {
  assertTrustedSender: (event: IpcMainInvokeEvent) => void
  /** The player window: null before it opens and after it closes, so read it when a handler runs. */
  mainWindow: () => BrowserWindow | null
  /** The player's API shared with the phone (src/core/api); its handlers only check the sender and call it. */
  api: CoreApi
  torrents: TorrentEngine
  settings: ProviderSettingsStore
  library: SeedLibrary
  ratings: RatingsStore
  playlists: PlaylistStore
  /** The Discord status; follows the `discordStatus` sharing setting. */
  presence: DiscordPresence
  /** The sandbox for an installed plugin, reused while its code is unchanged. */
  pluginRuntime: (manifest: PluginManifest, code: string, codeSha256: string) => PluginHost
  /** Builds the providers from the enabled settings, after a plugin's settings change. */
  rebuildProviders: () => void
  updater: Updater
  /** Shown while "close to tray" is on. */
  tray: AppTray
  autoBackup: AutoBackup
}
