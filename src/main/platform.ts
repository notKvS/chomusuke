import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { type FileStore, installPlatform } from '../core/platform.ts'
import { logger } from './log.ts'

export const nodeFiles: FileStore = {
  async readText(path) {
    try {
      return await readFile(path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw err
    }
  },
  writeText: (path, text) => writeFile(path, text, { encoding: 'utf8', mode: 0o600 }),
  rename: (from, to) => rename(from, to),
  copy: (from, to) => copyFile(from, to),
  makeDir: async path => {
    await mkdir(path, { recursive: true })
  },
  remove: path => rm(path, { force: true })
}

/** Must run before anything reads the app's files: core has no other way to reach the disk or the log. */
export function installNodePlatform(): void {
  installPlatform({ files: nodeFiles, logger })
}
