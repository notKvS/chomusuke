import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  handle('ratings:list', event => {
    assertTrustedSender(event)
    return api.getRatings()
  })

  handle('ratings:set', (event, infoHash, key, rating) => {
    assertTrustedSender(event)
    return api.rateTrack(infoHash, key, rating)
  })

  handle('ratings:set-song', (event, song, rating) => {
    assertTrustedSender(event)
    return api.rateSong(song, rating)
  })
}
