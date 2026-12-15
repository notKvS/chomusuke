import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

/** Lyrics for the song that's playing, from LRCLIB. */
export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  handle('lyrics:get', (event, query) => {
    assertTrustedSender(event)
    return api.getLyrics(query)
  })
}
