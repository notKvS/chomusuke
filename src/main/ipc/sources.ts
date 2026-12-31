import { readFile, stat } from 'node:fs/promises'
import { dialog } from 'electron'
import { toResult } from '../../core/api/sources.ts'
import { SourceError } from '../../core/source.ts'
import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

const MAX_TORRENT_FILE_BYTES = 10 * 1024 * 1024

export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api, torrents, library } = deps
  handle('source:load', (event, source, hints) => {
    assertTrustedSender(event)
    return api.loadSource(source, hints)
  })

  handle('source:open-song', (event, song) => {
    assertTrustedSender(event)
    return api.openSong(song)
  })

  handle('source:song-ref', (event, infoHash, key) => {
    assertTrustedSender(event)
    return api.getSongRef(infoHash, key)
  })

  handle('source:open-file', async event => {
    assertTrustedSender(event) // also guarantees mainWindow is set
    const mainWindow = deps.mainWindow()
    if (!mainWindow) return null
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Open a .torrent file',
      properties: ['openFile'],
      filters: [{ name: 'Torrent files', extensions: ['torrent'] }]
    })
    const filePath = picked.filePaths[0]
    if (picked.canceled || !filePath) return null
    return toResult(
      infoHash => library.touch(infoHash),
      async () => {
        const info = await stat(filePath)
        if (!info.isFile() || info.size > MAX_TORRENT_FILE_BYTES)
          throw new SourceError('That file is not a usable .torrent file.')
        return torrents.load(await readFile(filePath))
      }
    )
  })
}
