// The crash screen's page (crash.html): a small window of its own, opened by the main process when the app crashed.
import './global-styles'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import type { CrashBridge } from '../../shared/types'
import { CrashScreen } from './components/CrashScreen'
import { applyTheme, loadAppearance, loadBackgroundImage } from './theme/dom'

declare global {
  interface Window {
    chomusukeCrash: CrashBridge
  }
}

applyTheme(loadAppearance(), loadBackgroundImage())

const root = document.getElementById('root')
if (!root) throw new Error('crash.html is missing #root')

createRoot(root).render(
  <StrictMode>
    <CrashScreen bridge={window.chomusukeCrash} />
  </StrictMode>
)
