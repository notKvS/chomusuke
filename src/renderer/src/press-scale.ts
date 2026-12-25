const MAX_DIP = 0.08
const DIP_PX = 8

/** How far a pressed element shrinks: a few pixels, so big cards don't lurch while small buttons still visibly dip. */
export function pressScale(width: number, height: number): number {
  const size = Math.max(width, height)
  if (size <= 0) return 1
  return Math.round(Math.max(1 - MAX_DIP, 1 - DIP_PX / size) * 1000) / 1000
}
