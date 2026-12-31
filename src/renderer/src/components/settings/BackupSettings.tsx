import { useEffect, useState } from 'react'
import type { AutoBackupView, BackupFrequency } from '../../../../shared/types'
import { sanitizeAppearance } from '../../theme/appearance'
import type { AppearanceControls } from '../../theme/useAppearance'
import type { Ratings } from '../../useRatings'
import { Select } from '../controls/Select'
import { SettingRow } from '../controls/SettingRow'
import { type Status, StatusLine } from '../controls/StatusLine'
import { Icon } from '../Icon'
import './BackupSettings.css'

const FREQUENCIES: Array<{ value: BackupFrequency; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' }
]
const KEEP_OPTIONS = [3, 5, 10, 20]

function AutoBackupSettings({ looks }: { looks: AppearanceControls }) {
  const [view, setView] = useState<AutoBackupView | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.chomusuke.getAutoBackup().then(setView)
  }, [])

  if (!view) return null
  const off = view.frequency === 'off'
  const change = (patch: Partial<Pick<AutoBackupView, 'frequency' | 'keep'>>) =>
    void window.chomusuke.setAutoBackup({ frequency: view.frequency, keep: view.keep, ...patch }).then(setView)
  const backUpNow = async () => {
    setBusy(true)
    setView(await window.chomusuke.runAutoBackup(looks.appearance, true))
    setBusy(false)
  }
  const status: Status | null = busy
    ? { kind: 'busy', text: 'Saving a backup…' }
    : view.lastError
      ? { kind: 'error', text: view.lastError }
      : view.lastBackupAt
        ? { kind: 'ok', text: `Last automatic backup: ${new Date(view.lastBackupAt).toLocaleString()}` }
        : null

  return (
    <section className="shelf">
      <h2 className="shelf__title">Automatic backups</h2>
      <div className="sharing">
        <SettingRow
          title="Back up automatically"
          hint="While Chomusuke is open, a backup is saved on this schedule, so a lost or replaced computer doesn't take your likes, playlists and look with it."
        >
          <Select
            value={view.frequency}
            onChange={value => change({ frequency: value as BackupFrequency })}
            label="Back up automatically"
            options={FREQUENCIES}
          />
        </SettingRow>
        <SettingRow
          title="Backups to keep"
          hint="Older automatic backups are deleted from the folder. Backups you export yourself are never touched."
          off={off}
        >
          <Select
            value={String(view.keep)}
            disabled={off}
            onChange={value => change({ keep: Number(value) })}
            label="Backups to keep"
            options={KEEP_OPTIONS.map(keep => ({ value: String(keep), label: String(keep) }))}
          />
        </SettingRow>
        <SettingRow title="Backup folder" hint={view.folder}>
          <button
            type="button"
            className="pill-button"
            onClick={() => void window.chomusuke.chooseAutoBackupFolder().then(setView)}
          >
            Choose folder…
          </button>
          <button type="button" className="pill-button" disabled={busy} onClick={() => void backUpNow()}>
            Back up now
          </button>
        </SettingRow>
      </div>
      {status && <StatusLine status={status} as="p" />}
    </section>
  )
}

export function BackupSettings({ ratings, looks }: { ratings: Ratings; looks: AppearanceControls }) {
  const [status, setStatus] = useState<Status | null>(null)

  const exportBackup = async () => {
    const result = await window.chomusuke.exportBackup(looks.appearance)
    if (!result) return
    setStatus(
      result.ok
        ? { kind: 'ok', text: `Saved ${result.songs} rated songs and ${result.albums} saved albums to ${result.path}` }
        : { kind: 'error', text: result.error }
    )
  }

  const importBackup = async () => {
    const result = await window.chomusuke.importBackup()
    if (!result) return
    if (!result.ok) return setStatus({ kind: 'error', text: result.error })
    if (result.appearance) looks.replace(sanitizeAppearance(result.appearance))
    await ratings.reload()
    const albums = result.albums ? ` ${result.albums} saved albums are downloading again.` : ''
    setStatus({ kind: 'ok', text: `Imported ${result.songs} rated songs.${albums}` })
  }

  return (
    <>
      <p className="sources__lead">
        Save your liked and disliked songs, saved albums and appearance to a file, and import it into Chomusuke on
        another computer — Windows, macOS or Linux. Importing merges with what's there; saved albums are downloaded
        again.
      </p>
      <section className="shelf">
        <div className="backup__actions">
          <button type="button" className="solid-button" onClick={() => void exportBackup()}>
            <Icon name="download" size={18} /> Export backup…
          </button>
          <button type="button" className="ghost-button" onClick={() => void importBackup()}>
            <Icon name="upload" size={18} /> Import backup…
          </button>
        </div>
        {status && <StatusLine status={status} as="p" />}
      </section>
      {window.chomusuke.platform !== 'android' && <AutoBackupSettings looks={looks} />}
    </>
  )
}
