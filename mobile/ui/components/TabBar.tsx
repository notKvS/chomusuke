import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../../src/renderer/src/components/Icon'
import { TABS, type Tab } from '../tabs.ts'

/** The floating bottom tabs; `active` is the tab the page on show was opened from. */
export function TabBar({ active, onSelect }: { active: Tab; onSelect: (tab: Tab) => void }) {
  const nav = useRef<HTMLElement>(null)
  // The pill only slides once the bar has been painted, so it does not glide in from the left edge on start.
  const [ready, setReady] = useState(false)

  // The pill sits on the active button's real box, which changes size as its label grows and the old one's shrinks.
  const placePill = useCallback(() => {
    const el = nav.current
    const button = el?.querySelector<HTMLElement>('.tabbar__tab.is-active')
    if (!el || !button) return
    el.style.setProperty('--pill-x', `${button.offsetLeft}px`)
    el.style.setProperty('--pill-w', `${button.offsetWidth}px`)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the pill moves when the active tab changes
  useLayoutEffect(placePill, [active, placePill])

  useEffect(() => {
    const el = nav.current
    if (!el) return
    const observer = new ResizeObserver(placePill)
    for (const button of el.querySelectorAll('.tabbar__tab')) observer.observe(button)
    const frame = requestAnimationFrame(() => setReady(true))
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [placePill])

  return (
    <nav ref={nav} className={`tabbar ${ready ? 'is-ready' : ''}`} aria-label="Main">
      <span className="tabbar__pill" aria-hidden="true">
        {/* A new key replays the stretch each time the active tab changes. */}
        <span key={active} className="tabbar__pill-body" />
      </span>
      {TABS.map(({ tab, icon, label }) => (
        <button
          key={tab}
          type="button"
          className={`tabbar__tab ${tab === active ? 'is-active' : ''}`}
          aria-label={label}
          aria-current={tab === active ? 'page' : undefined}
          onClick={() => onSelect(tab)}
        >
          <Icon name={icon} size={22} />
          <span className="tabbar__label">{label}</span>
        </button>
      ))}
    </nav>
  )
}
