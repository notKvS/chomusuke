import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

/** Searching every enabled source, opening a result, and browsing sources by category on Explore. */
export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  handle('search:query', (event, query) => {
    assertTrustedSender(event)
    return api.search(query)
  })

  handle('search:shelf', (event, query) => {
    assertTrustedSender(event)
    return api.searchShelf(query)
  })

  handle('search:open', (event, albumId) => {
    assertTrustedSender(event)
    return api.openResult(albumId)
  })

  handle('explore:sources', event => {
    assertTrustedSender(event)
    return api.exploreSources()
  })

  handle('explore:browse', (event, sourceId, categoryId, page, region) => {
    assertTrustedSender(event)
    return api.browse(sourceId, categoryId, page, region)
  })

  handle('search:more', (event, sourceId, query, page) => {
    assertTrustedSender(event)
    return api.searchMore(sourceId, query, page)
  })
}
