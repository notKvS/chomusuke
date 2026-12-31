import { useEffect, useRef } from 'react'
import type { Appearance } from './theme/appearance'

const FIRST_CHECK_MS = 2 * 60 * 1000
const CHECK_EVERY_MS = 60 * 60 * 1000

/**
 * Asks the app hourly whether an automatic backup is due (it decides, from Settings → Backup), handing it the
 * current appearance to save along with the rest.
 */
export function useAutoBackup(appearance: Appearance): void {
  const latest = useRef(appearance)
  latest.current = appearance

  useEffect(() => {
    const check = () => void window.chomusuke.runAutoBackup(latest.current, false).catch(() => {})
    const first = setTimeout(check, FIRST_CHECK_MS)
    const timer = setInterval(check, CHECK_EVERY_MS)
    return () => {
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [])
}
