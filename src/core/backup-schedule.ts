// Automatic backups: how often, how many to keep, and the file names they get. Pure, so it runs in unit tests; the
// desktop's AutoBackup (src/main/auto-backup.ts) writes the files.
import type { BackupFrequency } from '../shared/types.ts'

export const BACKUP_FREQUENCIES: readonly BackupFrequency[] = ['off', 'daily', 'weekly']
export const BACKUP_KEEP_OPTIONS = [3, 5, 10, 20] as const

export interface AutoBackupSettings {
  frequency: BackupFrequency
  /** How many automatic backups stay in the folder; older ones are deleted. */
  keep: number
  /** Absolute folder path; unset means the default folder. */
  folder?: string
  lastBackupAt?: string
  lastError?: string
}

export const DEFAULT_AUTO_BACKUP: AutoBackupSettings = { frequency: 'off', keep: 5 }

const INTERVAL_MS: Record<Exclude<BackupFrequency, 'off'>, number> = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000
}
const FILE_NAME = /^chomusuke-auto-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/
/** A Windows drive path, a UNC share or a Unix path. */
const ABSOLUTE_PATH = /^(?:[a-zA-Z]:[\\/]|\\\\[^\\]|\/)/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Settings from disk or the renderer: each field is kept if valid, otherwise taken from `fallback`. */
export function sanitizeAutoBackup(
  raw: unknown,
  fallback: AutoBackupSettings = DEFAULT_AUTO_BACKUP
): AutoBackupSettings {
  const v = isRecord(raw) ? raw : {}
  const frequency = BACKUP_FREQUENCIES.includes(v.frequency as BackupFrequency)
    ? (v.frequency as BackupFrequency)
    : fallback.frequency
  const keep = (BACKUP_KEEP_OPTIONS as readonly unknown[]).includes(v.keep) ? (v.keep as number) : fallback.keep
  const folder =
    typeof v.folder === 'string' && v.folder.length <= 1024 && ABSOLUTE_PATH.test(v.folder) && !/\p{Cc}/u.test(v.folder)
      ? v.folder
      : fallback.folder
  const lastBackupAt =
    typeof v.lastBackupAt === 'string' && !Number.isNaN(Date.parse(v.lastBackupAt)) ? v.lastBackupAt : undefined
  const lastError = typeof v.lastError === 'string' ? v.lastError.slice(0, 300) : undefined
  return {
    frequency,
    keep,
    ...(folder ? { folder } : {}),
    ...(lastBackupAt ? { lastBackupAt } : {}),
    ...(lastError ? { lastError } : {})
  }
}

/** Whether the schedule wants a backup now: never while off, straight away the first time. */
export function backupDue(settings: AutoBackupSettings, now: Date): boolean {
  if (settings.frequency === 'off') return false
  if (!settings.lastBackupAt) return true
  return now.getTime() - Date.parse(settings.lastBackupAt) >= INTERVAL_MS[settings.frequency]
}

/** `chomusuke-auto-backup-2026-01-02T03-04-05.json`: sorts by date, and only automatic backups match it. */
export function autoBackupFileName(date: Date): string {
  return `chomusuke-auto-backup-${date.toISOString().slice(0, 19).replace(/:/g, '-')}.json`
}

/** The automatic backups beyond the newest `keep`; other files in the folder are never listed. */
export function backupsToDelete(names: string[], keep: number): string[] {
  return names
    .filter(name => FILE_NAME.test(name))
    .sort()
    .reverse()
    .slice(keep)
}
