// Global styles first: they declare the cascade-layer order before any component sheet uses a layer.
import '@fontsource/nunito/latin-500.css'
import '@fontsource/nunito/latin-700.css'
import '@fontsource/nunito/latin-800.css'
import '@fontsource/m-plus-rounded-1c/800.css'
import '@fontsource-variable/doto/wght.css'
import '../../src/renderer/src/assets/fonts/tiny5-duo.css'
import '../../src/renderer/src/styles/index.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '../../src/renderer/src/App'
import { ErrorBoundary } from '../../src/renderer/src/components/ErrorBoundary'
import { applyTheme, loadAppearance, loadBackgroundImage } from '../../src/renderer/src/theme/dom'
import { createPhoneApi } from './api.ts'
import { installTauriPlatform } from './platform.ts'

// No captureErrors() here: on desktop it forwards the console to the log file, but on the phone the console already
// is the log (logcat), and window.chomusuke.log writes to it.

applyTheme(loadAppearance(), loadBackgroundImage())

const root = document.getElementById('root')
if (!root) throw new Error('index.html is missing #root')

async function start(container: HTMLElement): Promise<void> {
  window.chomusuke = await createPhoneApi(await installTauriPlatform())
  createRoot(container).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>
  )
}

start(root).catch(err => {
  console.error('startup failed:', err)
  root.textContent = `Chomusuke couldn’t start: ${err}`
})
