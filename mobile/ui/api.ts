import { getVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { createCoreApi } from '../../src/core/api/index.ts'
import { createArtistLookup } from '../../src/core/genres.ts'
import { PlayHistory } from '../../src/core/history.ts'
import { logger } from '../../src/core/log.ts'
import { PlaylistStore } from '../../src/core/playlists.ts'
import { buildProviders } from '../../src/core/providers/build.ts'
import { CoverFinder } from '../../src/core/providers/covers.ts'
import { ProviderRegistry } from '../../src/core/providers/registry.ts'
import { ProviderSettingsStore, type SecretBox } from '../../src/core/providers/settings.ts'
import { RatingsStore } from '../../src/core/ratings.ts'
import { createSimilarSongs } from '../../src/core/similar.ts'
import type { ChomusukeApi, LibraryView, TorrentStats, UpdateState } from '../../src/shared/types.ts'
import { PhoneTorrents } from './torrents.ts'

const log = logger('app')

const STATS_INTERVAL_MS = 2000
const NOT_YET = { ok: false as const, error: 'Not available on the phone yet.' }

// Nothing is kept or seeded on the phone yet.
const EMPTY_LIBRARY: LibraryView = {
  sharing: {
    enabled: false,
    seedLibrary: false,
    seedStreamed: false,
    streamCacheGB: 2,
    uploadLimitKBps: 0,
    discordStatus: false,
    developerTools: false,
    autoUpdate: false
  },
  items: [],
  streamed: [],
  streamedBytes: 0,
  session: { uploaded: 0, uploadSpeed: 0 }
}

/** Fixture builds (`--features fixture`) answer with the magnet of their offline album; normal builds error. */
async function fixtureMagnet(): Promise<string | undefined> {
  try {
    return await invoke<string>('fixture_magnet')
  } catch {
    return undefined
  }
}

/** The player's API on the phone: core over the Rust engine, with what the phone can't do yet stubbed out. */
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
  await Promise.all([settings.load(), ratings.load(), playlists.load(), history.load()])

  const covers = new CoverFinder()
  const registry = new ProviderRegistry((albums, signal) => covers.fill(albums, signal))
  const [version, mediaBase, magnet] = await Promise.all([getVersion(), invoke<string>('media_base'), fixtureMagnet()])
  // A fixture build must never reach archive.org or an indexer: it searches nothing and plays only its own album.
  if (magnet) console.info('[fixture] magnet:', magnet)
  const rebuildProviders = magnet
    ? () => registry.setProviders([])
    : () =>
        registry.setProviders(
          buildProviders(settings.enabled(), { findRelease: (wanted, signal) => registry.findRelease(wanted, signal) })
        )

  const core = createCoreApi({
    torrents: new PhoneTorrents(invoke, mediaBase),
    registry,
    settings,
    ratings,
    playlists,
    history,
    artistInfo: createArtistLookup(),
    similarSongs: createSimilarSongs(),
    rebuildProviders,
    touchAlbum: async () => {},
    // LRCLIB asks apps to say who they are.
    userAgent: `Chomusuke/${version} (https://github.com/notKvS/chomusuke)`
  })

  const updateState: UpdateState = { currentVersion: version, status: { state: 'off' }, selfUpdate: false }
  const noop = async () => {}

  return {
    ...core,
    platform: 'android',
    openTorrentFile: async () => NOT_YET,
    importPlugins: async () => NOT_YET,
    setPluginOptions: async () => NOT_YET,
    testPlugin: async () => NOT_YET,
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
    getUpdateState: async () => updateState,
    checkForUpdates: async () => updateState,
    installUpdate: noop,
    downloadUpdate: noop,
    onUpdateState: () => () => {},
    windowControl: noop,
    isWindowMaximized: async () => false,
    onWindowMaximized: () => () => {},
    log: (level, message) => console[level](message),
    openLogs: noop,
    exportLogs: async () => null,
    reportCrash: async details => console.error('[crash]', details)
  }
}
