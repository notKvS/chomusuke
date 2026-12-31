import type { IconName } from '../../src/renderer/src/components/Icon'
import type { View } from '../../src/renderer/src/navigation'

export type Tab = 'home' | 'search' | 'explore' | 'library' | 'settings'

export const TABS: ReadonlyArray<{ tab: Tab; icon: IconName; label: string }> = [
  { tab: 'home', icon: 'home', label: 'Home' },
  { tab: 'search', icon: 'search', label: 'Search' },
  { tab: 'explore', icon: 'explore', label: 'Explore' },
  { tab: 'library', icon: 'library', label: 'Library' },
  { tab: 'settings', icon: 'settings', label: 'Settings' }
]

export const TAB_TITLES: Record<Tab, string> = {
  home: 'Home',
  search: 'Search',
  explore: 'Explore',
  library: 'Library',
  settings: 'Settings'
}

/** The tab a page belongs to; albums and overlays belong to none. */
export function tabOf(view: View): Tab | undefined {
  switch (view.kind) {
    case 'home':
    case 'explore':
    case 'library':
    case 'settings':
      return view.kind
    case 'search':
      return 'search'
    case 'liked':
    case 'queue':
    case 'saved':
    case 'playlist':
      return 'library'
  }
}
