/** How many lines away from the one being sung (before the first, from the top), capped where the fading stops. */
export function lineDistance(index: number, active: number): number {
  return Math.min(active < 0 ? index + 1 : Math.abs(index - active), 5)
}
