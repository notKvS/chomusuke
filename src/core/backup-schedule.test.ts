import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  autoBackupFileName,
  backupDue,
  backupsToDelete,
  DEFAULT_AUTO_BACKUP,
  sanitizeAutoBackup
} from './backup-schedule.ts'

test('automatic backup settings keep only known values and absolute folders', () => {
  assert.deepEqual(sanitizeAutoBackup(undefined), DEFAULT_AUTO_BACKUP)
  assert.deepEqual(sanitizeAutoBackup({ frequency: 'weekly', keep: 10, folder: 'C:\\Backups' }), {
    frequency: 'weekly',
    keep: 10,
    folder: 'C:\\Backups'
  })
  assert.equal(sanitizeAutoBackup({ folder: '/home/me/backups' }).folder, '/home/me/backups')
  assert.deepEqual(sanitizeAutoBackup({ frequency: 'hourly', keep: 7, folder: 'relative/path' }), DEFAULT_AUTO_BACKUP)
  assert.equal(sanitizeAutoBackup({ lastBackupAt: 'not a date' }).lastBackupAt, undefined)
})

test('a backup is due right away the first time, then once per day or week, never while off', () => {
  const now = new Date('2026-01-10T12:00:00Z')
  assert.equal(backupDue({ frequency: 'off', keep: 5 }, now), false)
  assert.equal(backupDue({ frequency: 'daily', keep: 5 }, now), true)
  assert.equal(backupDue({ frequency: 'daily', keep: 5, lastBackupAt: '2026-01-09T13:00:00Z' }, now), false)
  assert.equal(backupDue({ frequency: 'daily', keep: 5, lastBackupAt: '2026-01-09T12:00:00Z' }, now), true)
  assert.equal(backupDue({ frequency: 'weekly', keep: 5, lastBackupAt: '2026-01-05T12:00:00Z' }, now), false)
  assert.equal(backupDue({ frequency: 'weekly', keep: 5, lastBackupAt: '2026-01-03T12:00:00Z' }, now), true)
})

test('only the oldest automatic backups beyond the limit are deleted, never other files', () => {
  const names = [
    autoBackupFileName(new Date('2026-01-01T00:00:00Z')),
    autoBackupFileName(new Date('2026-01-03T00:00:00Z')),
    autoBackupFileName(new Date('2026-01-02T00:00:00Z')),
    'chomusuke-backup-2025-12-31.json',
    'notes.txt'
  ]
  assert.equal(names[0], 'chomusuke-auto-backup-2026-01-01T00-00-00.json')
  assert.deepEqual(backupsToDelete(names, 2), ['chomusuke-auto-backup-2026-01-01T00-00-00.json'])
  assert.deepEqual(backupsToDelete(names, 5), [])
})
