import { invoke } from '@tauri-apps/api/core'
import { appDataDir, join } from '@tauri-apps/api/path'
import * as fs from '@tauri-apps/plugin-fs'
import { fetch as httpFetch } from '@tauri-apps/plugin-http'
import { type FileStore, installPlatform, type Logger } from '../../src/core/platform.ts'
import type { SecretBox } from '../../src/core/providers/settings.ts'
import { createSecretBox, fromBase64 } from './secret-box.ts'

// Paths are absolute under the data dir; the fs scope only allows $APPDATA/core, away from prefs and the torrent cache.
const tauriFiles: FileStore = {
  async readText(path) {
    try {
      return await fs.readTextFile(path)
    } catch (err) {
      if (!(await fs.exists(path))) return undefined
      throw err
    }
  },
  writeText: (path, text) => fs.writeTextFile(path, text, { mode: 0o600 }),
  rename: (from, to) => fs.rename(from, to),
  copy: (from, to) => fs.copyFile(from, to),
  makeDir: path => fs.mkdir(path, { recursive: true }),
  async remove(path) {
    try {
      await fs.remove(path)
    } catch (err) {
      if (await fs.exists(path)) throw err
    }
  }
}

// Core follows redirects itself (redirect: 'manual') to vet every hop, so the native client must hand 3xx back.
const tauriFetch: typeof fetch = (input, init) =>
  httpFetch(input, init?.redirect === 'manual' ? { ...init, maxRedirections: 0 } : init)

function logger(scope: string): Logger {
  const tag = `[${scope}]`
  return {
    debug: (...params) => console.debug(tag, ...params),
    info: (...params) => console.info(tag, ...params),
    warn: (...params) => console.warn(tag, ...params),
    error: (...params) => console.error(tag, ...params)
  }
}

const noSecretBox: SecretBox = {
  available: () => false,
  encrypt: () => {
    throw new Error('Secure storage isn’t available')
  },
  decrypt: () => {
    throw new Error('Secure storage isn’t available')
  }
}

/** The Keystore-backed box; desktop dev builds have no SecretsPlugin, so they get one that refuses to store secrets. */
async function phoneSecretBox(): Promise<SecretBox> {
  try {
    const { key } = await invoke<{ key: string }>('plugin:secrets|data_key')
    return createSecretBox(fromBase64(key))
  } catch (err) {
    logger('secrets').error('No data key, so secrets can’t be saved:', err)
    return noSecretBox
  }
}

/** Must run before anything reads the app's files or the network. */
export async function installTauriPlatform(): Promise<{ dataDir: string; secretBox: SecretBox }> {
  installPlatform({ files: tauriFiles, logger, fetch: tauriFetch })
  const dataDir = await join(await appDataDir(), 'core')
  await tauriFiles.makeDir(dataDir)
  return { dataDir, secretBox: await phoneSecretBox() }
}
