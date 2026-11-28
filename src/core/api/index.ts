import type { CoreApi, CoreApiDeps } from './deps.ts'
import { createHomeApi } from './home.ts'
import { createLyricsApi } from './lyrics.ts'
import { createPlaylistsApi } from './playlists.ts'
import { createProvidersApi } from './providers.ts'
import { createRatingsApi } from './ratings.ts'
import { createSearchApi } from './search.ts'
import { createSourcesApi } from './sources.ts'

/** The player's API (the part every platform shares), built from what the platform supplies. */
export function createCoreApi(deps: CoreApiDeps): CoreApi {
  return {
    ...createProvidersApi(deps),
    ...createSourcesApi(deps),
    ...createSearchApi(deps),
    ...createRatingsApi(deps),
    ...createPlaylistsApi(deps),
    ...createHomeApi(deps),
    ...createLyricsApi(deps)
  }
}
