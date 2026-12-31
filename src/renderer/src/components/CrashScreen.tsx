import { useEffect, useState } from 'react'
import type { CrashBridge, CrashInfo } from '../../../shared/types'
import { Icon } from './Icon'
import { type Scene, Sticker } from './mascot/Sticker'
import './CrashScreen.css'

const CAST: Scene[] = ['crash-megumin', 'crash-aqua', 'crash-kazuma', 'crash-darkness']

/**
 * The crash screen: a character owns up to (or denies) the crash, says what happened, and offers the ways out.
 * Sharing the log saves it as a file for the developer, then the app closes; cancelling the save stays here.
 */
export function CrashScreen({ bridge }: { bridge: CrashBridge }) {
  const [scene] = useState(() => CAST[Math.floor(Math.random() * CAST.length)])
  const [info, setInfo] = useState<CrashInfo | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void bridge.info().then(setInfo, () => {})
  }, [bridge])

  const share = async () => {
    setSaving(true)
    setError(null)
    const result = await bridge.share().catch(() => ({ ok: false as const, error: 'Couldn’t save the log file.' }))
    setSaving(false)
    if (result && !result.ok) setError(result.error)
  }

  return (
    <main className="crash-screen">
      <Sticker scene={scene} size={150} stacked />
      <h1 className="crash-screen__title">Chomusuke crashed</h1>
      {info && <p className="crash-screen__what">{info.what}</p>}
      {info && <p className="crash-screen__note">{info.note}</p>}
      {error && (
        <p className="section-error" role="alert">
          <Icon name="error" size={18} />
          {error}
        </p>
      )}
      <div className="crash-screen__actions">
        {/* biome-ignore lint/a11y/noAutofocus: the one thing on screen, so the keyboard starts on the suggested way out */}
        <button type="button" className="solid-button" autoFocus onClick={() => void share()} disabled={saving}>
          {saving ? 'Saving…' : 'Share with developer'}
        </button>
        <button type="button" className="ghost-button" onClick={() => void bridge.restart()} disabled={saving}>
          Restart
        </button>
        <button type="button" className="ghost-button" onClick={() => void bridge.quit()} disabled={saving}>
          Quit
        </button>
      </div>
    </main>
  )
}
