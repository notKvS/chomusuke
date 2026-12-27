import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { type Appearance, DEFAULT_APPEARANCE, withPoster } from './appearance.ts'
import { applyTheme, loadAppearance, loadBackgroundImage, saveAppearance, saveBackgroundImage } from './dom.ts'
import { usePosterPalette } from './usePosterPalette.ts'

/**
 * Live appearance settings: applied to the DOM on every change and remembered across launches. `coverUrl` is the
 * cover of what's playing, for the Album Cover theme; `shown` is the look on screen, `appearance` what's saved.
 */
export function useAppearance(coverUrl?: string) {
  const [appearance, setAppearance] = useState<Appearance>(loadAppearance)
  const [image, setImageState] = useState<string | null>(loadBackgroundImage)
  const poster = usePosterPalette(coverUrl, appearance.followPoster)
  const shown = useMemo(() => withPoster(appearance, poster), [appearance, poster])

  useLayoutEffect(() => {
    const theme = applyTheme(shown, image)
    void window.chomusuke.setWindowAppearance({
      zoom: shown.uiScale / 100,
      titleBarColor: theme.titleBar.color
    })
  }, [shown, image])

  useEffect(() => saveAppearance(appearance), [appearance])

  const update = useCallback((patch: Partial<Appearance>) => setAppearance(prev => ({ ...prev, ...patch })), [])
  const replace = useCallback((next: Appearance) => setAppearance(next), [])
  const reset = useCallback(() => setAppearance(DEFAULT_APPEARANCE), [])

  /** Returns false if the image couldn't be stored (it still shows for this session). */
  const setImage = useCallback((next: string | null): boolean => {
    setImageState(next)
    return saveBackgroundImage(next)
  }, [])

  return { appearance, shown, update, replace, reset, image, setImage }
}

export type AppearanceControls = ReturnType<typeof useAppearance>
