/** How fast long text scrolls, in pixels a second. */
const SPEED = 30
/** Share of each loop spent moving; the rest is the pause at the start (the 15% hold in Marquee.css). */
const MOVING = 0.85

/** One loop of the scroll over `distance` pixels (the text and the gap before its repeat), in seconds. */
export function marqueeSeconds(distance: number): number {
  if (distance <= 0) return 0
  return Math.round((distance / SPEED / MOVING) * 10) / 10
}
