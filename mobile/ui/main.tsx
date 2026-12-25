import '../../src/renderer/src/global-styles'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from '../../src/renderer/src/components/ErrorBoundary'
import { installPressFeedback } from '../../src/renderer/src/press'
import { applyTheme, loadAppearance, loadBackgroundImage } from '../../src/renderer/src/theme/dom'
import { createPhoneApi } from './api.ts'
import { MobileApp } from './MobileApp.tsx'
import { installTauriPlatform } from './platform.ts'

// No captureErrors() here: on desktop it forwards the console to the log file, but on the phone the console already
// is the log (logcat), and window.chomusuke.log writes to it.

applyTheme(loadAppearance(), loadBackgroundImage())
installPressFeedback()

const root = document.getElementById('root')
if (!root) throw new Error('index.html is missing #root')

async function start(container: HTMLElement): Promise<void> {
  window.chomusuke = await createPhoneApi(await installTauriPlatform())
  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <MobileApp />
      </ErrorBoundary>
    </StrictMode>
  )
}

start(root).catch(err => {
  console.error('startup failed:', err)
  root.textContent = `Chomusuke couldn’t start: ${err}`
})
