import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { createCoreApi } from '../../src/core/api/index.ts'
import { createPluginsApi } from '../../src/core/api/plugins.ts'
import { createArtistLookup } from '../../src/core/genres.ts'
import { PlayHistory } from '../../src/core/history.ts'
import { logger } from '../../src/core/log.ts'
import { platformFetch } from '../../src/core/platform.ts'
import { PlaylistStore } from '../../src/core/playlists.ts'
import { BUNDLED_REPOSITORY, bundledPlugins } from '../../src/core/plugin-host/bundled.ts'
import { warmPlugins } from '../../src/core/plugin-host/provider.ts'
import { buildProviders } from '../../src/core/providers/build.ts'
import { CoverFinder } from '../../src/core/providers/covers.ts'
import { ProviderRegistry } from '../../src/core/providers/registry.ts'
import { ProviderSettingsStore, type SecretBox } from '../../src/core/providers/settings.ts'
import { RatingsStore } from '../../src/core/ratings.ts'
import { RecentAlbums } from '../../src/core/recent.ts'
import { createSimilarSongs } from '../../src/core/similar.ts'
import { regionOf } from '../../src/renderer/src/components/explore-choice.ts'
import type { AutoBackupView, ChomusukeApi, LibraryView, TorrentStats, UpdateState } from '../../src/shared/types.ts'
import { PhoneHttpSource } from './http-albums.ts'
import { openPluginFrame } from './plugins/frame.ts'
import { PhonePlugins } from './plugins/host.ts'
import { desktopUserAgent } from './plugins/user-agent.ts'
import { PhoneTorrents } from './torrents.ts'

const log = logger('app')

const STATS_INTERVAL_MS = 2000
const NOT_YET = { ok: false as const, error: 'Not available on the phone yet.' }
const NO_AUTO_BACKUP: AutoBackupView = { frequency: 'off', keep: 5, folder: '' }

const EMPTY_LIBRARY: LibraryView = {
  sharing: {
    enabled: false,
    seedLibrary: false,
    seedStreamed: false,
    streamCacheGB: 2,
    uploadLimitKBps: 0,
    discordStatus: false,
    developerTools: false,
    autoUpdate: false,
    closeToTray: false
  },
  items: [],
  streamed: [],
  streamedBytes: 0,
  session: { uploaded: 0, uploadSpeed: 0 }
}

/** Only fixture builds (`--features fixture`) have this command; normal builds error. */
async function fixtureMagnet(): Promise<string | undefined> {
  try {
    return await invoke<string>('fixture_magnet')
  } catch {
    return undefined
  }
}

export async function createPhoneApi({
  dataDir,
  secretBox
}: {
  dataDir: string
  secretBox: SecretBox
}): Promise<ChomusukeApi> {
  const settings = new ProviderSettingsStore(`${dataDir}/providers.json`, secretBox)
  const ratings = new RatingsStore(`${dataDir}/ratings.json`)
  const playlists = new PlaylistStore(`${dataDir}/playlists.json`)
  const history = new PlayHistory(`${dataDir}/history.json`)
  const recent = new RecentAlbums(`${dataDir}/recent.json`)
  await Promise.all([settings.load(), ratings.load(), playlists.load(), history.load(), recent.load()])
  try {
    await settings.syncBundled(BUNDLED_REPOSITORY, bundledPlugins())
  } catch (err) {
    log.error('could not install the bundled plugins:', err)
  }

  const covers = new CoverFinder()
  const registry = new ProviderRegistry((albums, signal) => covers.fill(albums, signal))
  const [version, mediaBase, httpBase, magnet] = await Promise.all([
    getVersion(),
    invoke<string>('media_base'),
    invoke<string>('http_base'),
    fixtureMagnet()
  ])
  // A fixture build must never reach archive.org or an indexer: it searches nothing and plays only its own album.
  if (magnet) console.info('[fixture] magnet:', magnet)
  const plugins = new PhonePlugins({
    openFrame: openPluginFrame,
    fetch: platformFetch(),
    userAgent: desktopUserAgent(navigator.userAgent)
  })
  const pluginRuntime = plugins.runtime.bind(plugins)
  const rebuildProviders = magnet
    ? () => registry.setProviders([])
    : () => {
        const enabled = settings.enabled()
        registry.setProviders(
          buildProviders(enabled, {
            pluginRuntime,
            findRelease: (wanted, signal) => registry.findRelease(wanted, signal)
          })
        )
        plugins.retain(new Set(enabled.flatMap(p => (p.type === 'plugin' ? [`plugin-${p.manifest.id}`] : []))))
        void warmPlugins(
          enabled.flatMap(p =>
            p.type === 'plugin' && p.manifest.type !== 'chart' ? [pluginRuntime(p.manifest, p.code, p.codeSha256)] : []
          )
        )
      }

  const phoneHttp = new PhoneHttpSource(invoke, httpBase, (provider, ref) => registry.resolveTrack(provider, ref))
  // The engine asks for the file of a track that came without one when the player wants it (see http-albums.ts).
  void listen<[string, number]>('http-pending', ({ payload: [id, index] }) => void phoneHttp.resolve(id, index)).catch(
    err => log.error('could not listen for tracks to look up:', err)
  )

  const core = createCoreApi({
    torrents: new PhoneTorrents(invoke, mediaBase),
    httpSource: phoneHttp,
    registry,
    settings,
    ratings,
    playlists,
    history,
    recent,
    artistInfo: createArtistLookup(),
    similarSongs: createSimilarSongs(),
    rebuildProviders,
    touchAlbum: async () => {},
    // LRCLIB asks apps to say who they are.
    userAgent: `Chomusuke/${version} (https://github.com/notKvS/chomusuke)`,
    deviceCountry: regionOf(navigator.language)
  })

  const {
    importPlugins,
    setPluginOptions,
    testPlugin,
    getPluginUpdates,
    setPluginAutoUpdate,
    updatePlugins,
    startAutoUpdates
  } = createPluginsApi({
    settings,
    rebuildProviders,
    pluginRuntime
  })
  // A fixture build reaches no plugin site, so it doesn't look for updates either.
  if (!magnet) startAutoUpdates()

  const updateState: UpdateState = { currentVersion: version, status: { state: 'off' }, selfUpdate: false }
  const noop = async () => {}

  return {
    ...core,
    platform: 'android',
    openTorrentFile: async () => NOT_YET,
    importPlugins,
    setPluginOptions,
    testPlugin,
    getPluginUpdates,
    setPluginAutoUpdate,
    updatePlugins,
    passPluginBotCheck: async () => NOT_YET,
    onStats: listener => {
      const timer = setInterval(() => {
        invoke<TorrentStats[]>('torrent_stats').then(listener, err => log.warn('torrent stats failed:', err))
      }, STATS_INTERVAL_MS)
      return () => clearInterval(timer)
    },
    setWindowAppearance: noop,
    getTorrentDetails: async () => null,
    saveTorrentFile: async () => NOT_YET,
    copyMagnet: async () => false,
    getLibrary: async () => EMPTY_LIBRARY,
    keepAlbum: async () => NOT_YET,
    removeFromLibrary: async () => ({ ok: true, library: EMPTY_LIBRARY }),
    clearStreamed: async () => ({ ok: true, library: EMPTY_LIBRARY }),
    openLibraryAlbum: async () => NOT_YET,
    setSharing: async () => ({ ok: true, library: EMPTY_LIBRARY }),
    setNowPlaying: noop,
    getDiscordStatus: async () => ({ kind: 'off' }),
    exportBackup: async () => NOT_YET,
    importBackup: async () => NOT_YET,
    getAutoBackup: async () => NO_AUTO_BACKUP,
    setAutoBackup: async () => NO_AUTO_BACKUP,
    chooseAutoBackupFolder: async () => NO_AUTO_BACKUP,
    runAutoBackup: async () => NO_AUTO_BACKUP,
    getUpdateState: async () => updateState,
    checkForUpdates: async () => updateState,
    installUpdate: noop,
    downloadUpdate: noop,
    onUpdateState: () => () => {},
    onTrayCommand: () => () => {},
    windowControl: noop,
    isWindowMaximized: async () => false,
    onWindowMaximized: () => () => {},
    log: (level, message) => console[level](message),
    openLogs: noop,
    exportLogs: async () => null,
    reportCrash: async details => console.error('[crash]', details)
  }
}
