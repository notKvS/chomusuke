import type { IpcDeps } from './deps.ts'
import { handle } from './guard.ts'

export function register(deps: IpcDeps): void {
  const { assertTrustedSender, api } = deps
  // Results so far go back as `search:progress` events, tagged with the id the renderer gave this search.
  handle('search:query', (event, query, searchId) => {
    assertTrustedSender(event)
    if (!Number.isSafeInteger(searchId)) return api.search(query)
    return api.search(query, results => {
      if (!event.sender.isDestroyed()) event.sender.send('search:progress', searchId, results)
    })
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
