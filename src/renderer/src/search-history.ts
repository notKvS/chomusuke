// Recent searches, suggested while typing in the search box. Kept in localStorage on this device only.

const SEARCHES_KEY = 'chomusuke.recentSearches'
const SUGGEST_KEY = 'chomusuke.searchSuggestions'
const MAX_SEARCHES = 20
const MAX_QUERY = 200

/** Newest first, the same search (ignoring case) only once. */
export function addSearch(list: readonly string[], query: string): string[] {
  const clean = query.trim().slice(0, MAX_QUERY)
  if (!clean) return [...list]
  const lower = clean.toLowerCase()
  return [clean, ...list.filter(item => item.toLowerCase() !== lower)].slice(0, MAX_SEARCHES)
}

/** Up to `limit` past searches for what's typed: ones starting with it first, then ones containing it. */
export function matchSearches(list: readonly string[], input: string, limit = 6): string[] {
  const typed = input.trim().toLowerCase()
  if (!typed) return list.slice(0, limit)
  const starting: string[] = []
  const containing: string[] = []
  for (const item of list) {
    const lower = item.toLowerCase()
    if (lower === typed) continue
    if (lower.startsWith(typed)) starting.push(item)
    else if (lower.includes(typed)) containing.push(item)
  }
  return [...starting, ...containing].slice(0, limit)
}

export function searchSuggestionsEnabled(): boolean {
  try {
    return localStorage.getItem(SUGGEST_KEY) !== 'off'
  } catch {
    return true
  }
}

/** Turning suggestions off also forgets the searches kept so far. */
export function setSearchSuggestionsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SUGGEST_KEY, enabled ? 'on' : 'off')
    if (!enabled) localStorage.removeItem(SEARCHES_KEY)
  } catch {
    // Not remembered: it stays as it was next launch.
  }
}

export function recentSearches(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SEARCHES_KEY) ?? '[]')
    return Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === 'string').slice(0, MAX_SEARCHES)
      : []
  } catch {
    return []
  }
}

export function rememberSearch(query: string): void {
  if (!searchSuggestionsEnabled()) return
  try {
    localStorage.setItem(SEARCHES_KEY, JSON.stringify(addSearch(recentSearches(), query)))
  } catch {
    // Suggestions are a convenience only.
  }
}

export function clearRecentSearches(): void {
  try {
    localStorage.removeItem(SEARCHES_KEY)
  } catch {
    // Nothing to clear.
  }
}
