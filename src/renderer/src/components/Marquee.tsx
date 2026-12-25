import { type CSSProperties, createElement, useLayoutEffect, useRef, useState } from 'react'
import { marqueeSeconds } from '../marquee'
import './Marquee.css'

interface Props {
  text: string
  className?: string
  as?: 'span' | 'h2' | 'p'
}

/**
 * One line of text that, when it doesn't fit, scrolls on in a loop after a second's pause: a copy follows it, so when
 * the end has gone by the start is back in place and the loop begins again. Text that fits (and any text under reduced
 * motion) stays still with an ellipsis.
 */
export function Marquee({ text, className = '', as = 'span' }: Props) {
  const box = useRef<HTMLElement>(null)
  // How far one loop travels: the text plus the gap before its copy. 0 while the text fits.
  const [distance, setDistance] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: new text needs measuring again
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const copy = el.querySelector<HTMLElement>('.marquee__copy')
      if (!copy) return
      // The copy's padding is the gap; it is only there while scrolling, so the fit check leaves it out.
      const gap = Number.parseFloat(getComputedStyle(copy).paddingRight) || 0
      const width = copy.getBoundingClientRect().width
      setDistance(width - gap > el.clientWidth + 1 ? Math.ceil(width) : 0)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [text, distance > 0])

  const scrolling = distance > 0
  return createElement(
    as,
    {
      ref: box,
      className: `marquee ${scrolling ? 'is-scrolling' : ''} ${className}`,
      style: scrolling
        ? ({
            '--marquee-distance': `${distance}px`,
            '--marquee-duration': `${marqueeSeconds(distance)}s`
          } as CSSProperties)
        : undefined,
      title: scrolling ? text : undefined
    },
    // A new key restarts the loop from the start, with its pause, when the text changes.
    createElement(
      'span',
      { key: text, className: 'marquee__track' },
      createElement('span', { className: 'marquee__copy' }, text),
      scrolling && createElement('span', { className: 'marquee__copy', 'aria-hidden': true }, text)
    )
  )
}
