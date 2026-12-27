/** How far a swipe must travel to count: 80 px, or a quarter of the cover on a small one. */
const DISTANCE = 80

/** What a horizontal swipe of `dx` pixels across a cover `width` wide does: left is next, right is previous. */
export function swipeAction(
  dx: number,
  width: number,
  can: { hasNext: boolean; hasPrev: boolean }
): 'next' | 'prev' | null {
  if (Math.abs(dx) < Math.min(DISTANCE, width / 4)) return null
  if (dx < 0) return can.hasNext ? 'next' : null
  return can.hasPrev ? 'prev' : null
}
