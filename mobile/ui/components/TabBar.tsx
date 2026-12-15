import { Icon, type IconName } from '../../../src/renderer/src/components/Icon'

export type Tab = 'home' | 'explore' | 'library'

const TABS: Array<[Tab, IconName, string]> = [
  ['home', 'home', 'Home'],
  ['explore', 'explore', 'Explore'],
  ['library', 'library', 'Library']
]

/** The bottom tabs; `active` is the tab the page on show was opened from. */
export function TabBar({ active, onSelect }: { active: Tab; onSelect: (tab: Tab) => void }) {
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(([tab, icon, label]) => (
        <button
          key={tab}
          type="button"
          className={`tabbar__tab ${tab === active ? 'is-active' : ''}`}
          aria-current={tab === active ? 'page' : undefined}
          onClick={() => onSelect(tab)}
        >
          <Icon name={icon} size={22} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}
