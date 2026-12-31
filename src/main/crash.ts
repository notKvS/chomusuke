import path from 'node:path'
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent, ipcMain, shell } from 'electron'
import type { CrashInfo, ShareResult } from '../shared/types.ts'
import { type CrashKind, crashDetail, crashWhat, SHARE_NOTE } from './crash-info.ts'
import { logger } from './log.ts'
import { saveLogFile } from './log-export.ts'

const log = logger('crash')

/** Quitting runs the app's shutdown (saving albums…); if the crash left that stuck, leave anyway after this long. */
const LEAVE_AFTER_MS = 5000
/** The crash screen is a page of its own; one that doesn't show by then gives way to the native dialog. */
const SCREEN_TIMEOUT_MS = 5000

let handling = false

/**
 * Tells the user the app crashed and what to do about it, then restarts or quits. "Share with developer" saves the
 * log as a file (and shows it in its folder) so the user can send it on, then quits. The crash screen is a small
 * window of its own (a fresh page, since the player window may be the thing that died); when even that can't open,
 * a native dialog asks instead. Only one crash is handled: whatever else fails meanwhile is only logged.
 */
export async function handleCrash(kind: CrashKind, error?: unknown): Promise<void> {
  if (handling) return
  handling = true
  log.error(`crashed (${kind}):`, error)
  let restart = true
  try {
    restart = await askInWindow(kind)
  } catch (err) {
    log.warn('the crash screen didn’t open; asking with a dialog:', err)
    try {
      restart = await ask(kind)
    } catch (err) {
      log.error('the crash dialog failed:', err)
    }
  }
  if (restart) app.relaunch()
  app.quit()
  setTimeout(() => app.exit(0), LEAVE_AFTER_MS).unref()
}

/** Saves the log for the developer next to `parent` and shows it in its folder. */
async function shareLog(kind: CrashKind, parent: BrowserWindow | null): Promise<ShareResult> {
  const saved = await saveLogFile(parent, [`Crash: ${kind}`])
  if (saved?.ok) shell.showItemInFolder(saved.path)
  return saved && (saved.ok ? { ok: true } : { ok: false, error: saved.error })
}

/** Where the crash screen page is: the dev server while developing, the build otherwise. */
function loadScreen(win: BrowserWindow): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl)
    void win.loadURL(new URL('crash.html', devUrl.endsWith('/') ? devUrl : `${devUrl}/`).toString())
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/crash.html'))
}

/**
 * Shows the crash screen until the user picks something that ends it; true to restart, false to quit (sharing the
 * log, or closing the window, quits). Rejects when the screen can't be shown, so the native dialog asks instead.
 */
function askInWindow(kind: CrashKind): Promise<boolean> {
  const win = new BrowserWindow({
    width: 480,
    height: 600,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: '#000000',
    title: 'Chomusuke crashed',
    icon: path.join(
      import.meta.dirname,
      process.platform === 'win32' ? '../../build/icon.ico' : '../../build/icon.png'
    ),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/crash.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  const fromScreen = (event: IpcMainInvokeEvent) => event.sender === win.webContents

  return new Promise<boolean>((resolve, reject) => {
    let settled = false
    const channels = ['crash-screen:info', 'crash-screen:share', 'crash-screen:restart', 'crash-screen:quit']
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      for (const channel of channels) ipcMain.removeHandler(channel)
      done()
      if (!win.isDestroyed()) win.destroy()
    }
    const leave = (restart: boolean) => settle(() => resolve(restart))
    const fail = (why: string) => settle(() => reject(new Error(why)))

    const timer = setTimeout(() => fail(`it didn't show within ${SCREEN_TIMEOUT_MS / 1000} s`), SCREEN_TIMEOUT_MS)
    win.once('ready-to-show', () => {
      clearTimeout(timer)
      win.show()
    })
    win.webContents.on('render-process-gone', (_event, details) => fail(`its page ended (${details.reason})`))
    // Closing the window closes the app.
    win.on('closed', () => leave(false))

    ipcMain.handle('crash-screen:info', (event): CrashInfo | undefined =>
      fromScreen(event) ? { what: crashWhat(kind), note: SHARE_NOTE } : undefined
    )
    ipcMain.handle('crash-screen:share', async (event): Promise<ShareResult> => {
      if (!fromScreen(event)) return null
      const shared = await shareLog(kind, win)
      if (shared?.ok) leave(false)
      return shared
    })
    ipcMain.handle('crash-screen:restart', event => {
      if (fromScreen(event)) leave(true)
    })
    ipcMain.handle('crash-screen:quit', event => {
      if (fromScreen(event)) leave(false)
    })
    loadScreen(win)
  })
}

/** The native dialog, for when the crash screen can't open: true to restart, false to quit. */
async function ask(kind: CrashKind): Promise<boolean> {
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      title: 'Chomusuke crashed',
      message: 'Something went wrong and Chomusuke has to restart.',
      detail: crashDetail(kind),
      buttons: ['Share with developer', 'Restart', 'Quit'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    })
    if (response === 1) return true
    if (response === 2) return false

    const shared = await shareLog(kind, null)
    if (shared?.ok) return false
    // Cancelled, or it couldn't be saved (say so): back to the choices.
    if (shared) await dialog.showMessageBox({ type: 'warning', message: shared.error, buttons: ['OK'] })
  }
}

/** Errors in the main process that nothing caught end in the crash screen instead of Electron's bare dialog. */
export function watchForCrashes(): void {
  process.on('uncaughtException', error => void handleCrash('main-error', error))
}
