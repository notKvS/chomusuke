import type { IconName } from '../../src/renderer/src/components/Icon'
import type { View } from '../../src/renderer/src/navigation'

export type Tab = 'home' | 'explore' | 'library' | 'settings'

export const TABS: ReadonlyArray<{ tab: Tab; icon: IconName; label: string }> = [
  { tab: 'home', icon: 'home', label: 'Home' },
  { tab: 'explore', icon: 'explore', label: 'Explore' },
  { tab: 'library', icon: 'library', label: 'Library' },
  { tab: 'settings', icon: 'settings', label: 'Settings' }
]

export const TAB_TITLES: Record<Tab, string> = {
  home: 'Home',
  explore: 'Explore',
  library: 'Library',
  settings: 'Settings'
}

/** The tab a page belongs to; search results, albums and overlays belong to none. */
export function tabOf(view: View): Tab | undefined {
  switch (view.kind) {
    case 'home':
    case 'explore':
    case 'library':
    case 'settings':
      return view.kind
    case 'liked':
    case 'saved':
    case 'playlist':
      return 'library'
  }
}
