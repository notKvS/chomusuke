import { mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import {
  type AutoBackupSettings,
  autoBackupFileName,
  backupDue,
  backupsToDelete,
  DEFAULT_AUTO_BACKUP,
  sanitizeAutoBackup
} from '../core/backup-schedule.ts'
import { readJsonFile, writeJsonFile } from '../core/json-file.ts'
import type { AutoBackupView } from '../shared/types.ts'
import { logger } from './log.ts'

const log = logger('backup')

/**
 * Backups saved on a schedule (`auto-backup.json` holds the schedule): a new file in the chosen folder when one is
 * due, keeping only the newest few. What goes in each file is up to the caller's `write`.
 */
export class AutoBackup {
  private settings: AutoBackupSettings = DEFAULT_AUTO_BACKUP
  private running: Promise<AutoBackupView> | null = null
  private readonly file: string
  private readonly defaultFolder: string

  constructor(file: string, defaultFolder: string) {
    this.file = file
    this.defaultFolder = defaultFolder
  }

  async load(): Promise<void> {
    this.settings = sanitizeAutoBackup(await readJsonFile(this.file))
  }

  view(): AutoBackupView {
    const { frequency, keep, folder, lastBackupAt, lastError } = this.settings
    return {
      frequency,
      keep,
      folder: folder ?? this.defaultFolder,
      ...(lastBackupAt ? { lastBackupAt } : {}),
      ...(lastError ? { lastError } : {})
    }
  }

  /** How often and how many; the folder only changes through {@link setFolder}. */
  async set(raw: unknown): Promise<AutoBackupView> {
    const { frequency, keep } = sanitizeAutoBackup(raw, this.settings)
    this.settings = { ...this.settings, frequency, keep }
    await this.persist()
    return this.view()
  }

  async setFolder(folder: string): Promise<AutoBackupView> {
    this.settings = sanitizeAutoBackup({ ...this.settings, folder }, this.settings)
    await this.persist()
    return this.view()
  }

  /** Saves a backup when one is due (or now, with `force`). One at a time. */
  run(write: (file: string) => Promise<void>, force: boolean): Promise<AutoBackupView> {
    if (!force && !backupDue(this.settings, new Date())) return Promise.resolve(this.view())
    this.running ??= this.save(write).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async save(write: (file: string) => Promise<void>): Promise<AutoBackupView> {
    const now = new Date()
    const folder = this.settings.folder ?? this.defaultFolder
    const { lastError: _previous, ...rest } = this.settings
    try {
      await mkdir(folder, { recursive: true })
      await write(path.join(folder, autoBackupFileName(now)))
      this.settings = { ...rest, lastBackupAt: now.toISOString() }
      log.info('saved an automatic backup in', folder)
    } catch (err) {
      log.error('automatic backup failed:', err)
      this.settings = { ...rest, lastError: 'Couldn’t save a backup in that folder.' }
    }
    await this.prune(folder)
    await this.persist().catch(err => log.warn('couldn’t remember the backup schedule:', err))
    return this.view()
  }

  private async prune(folder: string): Promise<void> {
    const names = await readdir(folder).catch(() => [])
    for (const name of backupsToDelete(names, this.settings.keep)) {
      await rm(path.join(folder, name), { force: true }).catch(err => log.warn(`couldn’t remove ${name}:`, err))
    }
  }

  private async persist(): Promise<void> {
    await writeJsonFile(this.file, JSON.stringify(this.settings, null, 2))
  }
}
