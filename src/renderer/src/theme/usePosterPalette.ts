import { useEffect, useState } from 'react'
import { imagePixels } from './dom.ts'
import { posterPaletteFromPixels } from './imagePalette.ts'

type Palette = { accent: string; accent2: string }

const MAX_REMEMBERED = 60
const remembered = new Map<string, Palette | null>()

/**
 * Dark-mode accents taken from the main colour of the cover that's playing, for the Album Cover theme. While the next cover is read the
 * previous colours stay, so the app doesn't flash black between songs. Null with no cover, or one without colour.
 */
export function usePosterPalette(coverUrl: string | undefined, enabled: boolean): Palette | null {
  const [palette, setPalette] = useState<Palette | null>(null)

  useEffect(() => {
    if (!enabled || !coverUrl) return setPalette(null)
    if (remembered.has(coverUrl)) return setPalette(remembered.get(coverUrl) ?? null)
    let current = true
    imagePixels(coverUrl)
      .then(posterPaletteFromPixels)
      .catch(() => null)
      .then(found => {
        remembered.set(coverUrl, found)
        if (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value as string)
        if (current) setPalette(found)
      })
    return () => {
      current = false
    }
  }, [coverUrl, enabled])

  return palette
}
