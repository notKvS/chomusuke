import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../../src/renderer/src/components/Icon'
import { TABS, type Tab } from '../tabs.ts'

/** The floating bottom tabs; `active` is the tab the page on show was opened from. */
export function TabBar({ active, onSelect }: { active: Tab; onSelect: (tab: Tab) => void }) {
  const nav = useRef<HTMLElement>(null)
  // The pill only slides once the bar has been painted, so it does not glide in from the left edge on start.
  const [ready, setReady] = useState(false)

  // The pill goes to the box the active button will have once the label transitions have finished: the buttons' sizes
  // without their labels, plus the active label's full width. Every call during the transitions computes the same
  // numbers, so the pill's spring is started once per tab change and is not restarted while the label grows.
  const placePill = useCallback(() => {
    const el = nav.current
    if (!el) return
    const style = getComputedStyle(el)
    const gap = Number.parseFloat(style.columnGap) || 0
    let x = Number.parseFloat(style.paddingLeft) || 0
    let width = 0
    for (const button of el.querySelectorAll<HTMLElement>('.tabbar__tab')) {
      const label = button.querySelector<HTMLElement>('.tabbar__label')
      const isActive = button.classList.contains('is-active')
      const final =
        button.getBoundingClientRect().width -
        (label?.getBoundingClientRect().width ?? 0) +
        (isActive ? (label?.scrollWidth ?? 0) : 0)
      if (isActive) {
        width = final
        break
      }
      x += final + gap
    }
    // Rounded so that float noise between calls does not count as a new target.
    el.style.setProperty('--pill-x', `${Math.round(x * 100) / 100}px`)
    el.style.setProperty('--pill-w', `${Math.round(width * 100) / 100}px`)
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
