import type { LoadResult } from '../../shared/types'

/**
 * Opens the first of these search results that works: a song found on several sources falls back to the next one.
 * Stops early (with the last failure) once `wanted` says nobody waits for it any more.
 */
export async function openFirst(
  ids: string[],
  open: (id: string) => Promise<LoadResult>,
  wanted: () => boolean
): Promise<LoadResult> {
  let result: LoadResult = { ok: false, error: 'That result is no longer available.' }
  for (const id of ids) {
    result = await open(id)
    if (result.ok || !wanted()) return result
  }
  return result
}
