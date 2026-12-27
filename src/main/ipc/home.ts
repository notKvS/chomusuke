import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  handle('history:record', (event, song) => {
    assertTrustedSender(event)
    return api.recordPlay(song)
  })

  handle('history:size', event => {
    assertTrustedSender(event)
    return api.getHistorySize()
  })

  handle('history:clear', event => {
    assertTrustedSender(event)
    return api.clearHistory()
  })

  handle('recent:list', event => {
    assertTrustedSender(event)
    return api.getRecentAlbums()
  })

  handle('recent:remember', (event, infoHash, key, info) => {
    assertTrustedSender(event)
    return api.rememberAlbum(infoHash, key, info)
  })

  handle('home:shelves', event => {
    assertTrustedSender(event)
    return api.getHomeShelves()
  })

  handle('home:similar', (event, artistMbid) => {
    assertTrustedSender(event)
    return api.getSimilarSongs(artistMbid)
  })

  handle('radio:next', (event, ended) => {
    assertTrustedSender(event)
    return api.getRadioSongs(ended)
  })
}
