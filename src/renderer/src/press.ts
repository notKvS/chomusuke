import { pressScale } from './press-scale'

const PRESSABLE = 'button, [role="button"], [role="tab"], [role="switch"], [role="menuitem"]'

/**
 * Every button dips while pressed and springs back on release. It animates the `scale` property, not `transform`,
 * so it adds to whatever transform or transition a component already has instead of replacing it. One listener on
 * the document covers buttons rendered later too.
 */
export function installPressFeedback(): void {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)')
  let pressed: { el: HTMLElement; scale: number; down: Animation } | undefined

  const target = (event: Event): HTMLElement | undefined => {
    const el = (event.target as Element | null)?.closest<HTMLElement>(PRESSABLE)
    if (!el || el.matches(':disabled, [aria-disabled="true"]') || still.matches) return undefined
    return el
  }
  const scaleOf = (el: HTMLElement) => {
    const box = el.getBoundingClientRect()
    return pressScale(box.width, box.height)
  }
  const release = () => {
    if (!pressed) return
    const { el, scale, down } = pressed
    pressed = undefined
    down.cancel()
    el.animate([{ scale: `${scale}` }, { scale: '1.03' }, { scale: '1' }], { duration: 260, easing: 'ease-out' })
  }

  document.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    const el = target(event)
    if (!el) return
    release()
    const scale = scaleOf(el)
    const down = el.animate([{ scale: '1' }, { scale: `${scale}` }], {
      duration: 90,
      easing: 'ease-out',
      fill: 'forwards'
    })
    pressed = { el, scale, down }
  })
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  // Enter or Space: a click with no pointer behind it gets the whole dip at once.
  document.addEventListener('click', event => {
    if (event.detail !== 0) return
    const el = target(event)
    if (!el) return
    el.animate([{ scale: '1' }, { scale: `${scaleOf(el)}` }, { scale: '1' }], { duration: 220, easing: 'ease-out' })
  })
}
