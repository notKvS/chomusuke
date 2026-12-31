// The seconds ← and → move the song by (desktop), kept in localStorage. Pure helpers, so they run in unit tests.

const SEEK_STEP_KEY = 'chomusuke.seekStep'
export const SEEK_STEPS = [5, 10, 15, 30] as const
const DEFAULT_SEEK_STEP = 10

export function seekStep(): number {
  try {
    const value = Number(localStorage.getItem(SEEK_STEP_KEY))
    return (SEEK_STEPS as readonly number[]).includes(value) ? value : DEFAULT_SEEK_STEP
  } catch {
    return DEFAULT_SEEK_STEP
  }
}

export function setSeekStep(seconds: number): void {
  try {
    localStorage.setItem(SEEK_STEP_KEY, String(seconds))
  } catch {
    // Not remembered: the default comes back next launch.
  }
}

export interface KeyPress {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** How far a key press seeks: ← back and → forward by `step`; anything else (or with a modifier, e.g. Alt+← for Back) is null. */
export function seekKeyDelta(event: KeyPress, step: number): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null
  if (event.key === 'ArrowLeft') return -step
  if (event.key === 'ArrowRight') return step
  return null
}
