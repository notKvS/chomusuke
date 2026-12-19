import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

/** User playlists. */
export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  handle('playlists:list', event => {
    assertTrustedSender(event)
    return api.getPlaylists()
  })

  handle('playlists:create', (event, name) => {
    assertTrustedSender(event)
    return api.createPlaylist(name)
  })

  handle('playlists:rename', (event, id, name) => {
    assertTrustedSender(event)
    return api.renamePlaylist(id, name)
  })

  handle('playlists:delete', (event, id) => {
    assertTrustedSender(event)
    return api.deletePlaylist(id)
  })

  handle('playlists:add', (event, id, infoHash, key) => {
    assertTrustedSender(event)
    return api.addToPlaylist(id, infoHash, key)
  })

  handle('playlists:add-songs', (event, id, songs) => {
    assertTrustedSender(event)
    return api.addSongsToPlaylist(id, songs)
  })

  handle('playlists:remove', (event, id, songId) => {
    assertTrustedSender(event)
    return api.removeFromPlaylist(id, songId)
  })

  handle('playlists:move', (event, id, from, to) => {
    assertTrustedSender(event)
    return api.moveInPlaylist(id, from, to)
  })
}
