import './global-styles'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ErrorBoundary } from './components/ErrorBoundary'
import { captureErrors } from './log'
import { installPressFeedback } from './press'
import { applyTheme, loadAppearance, loadBackgroundImage } from './theme/dom'

captureErrors()
installPressFeedback()

// Apply the saved theme before the first paint so there's no flash of the default colours.
applyTheme(loadAppearance(), loadBackgroundImage())

const root = document.getElementById('root')
if (!root) throw new Error('index.html is missing #root')

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
