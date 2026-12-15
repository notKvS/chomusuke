// Checks shared by every IPC handler: who may call, and cleaning up what the renderer sends.
import { type BrowserWindow, type IpcMainInvokeEvent, ipcMain } from 'electron'
import { describeArgs, failureOf, logger } from '../log.ts'

const log = logger('ipc')

/** Polled, or sent on every step of a slider: logged only when they fail. */
const QUIET_CHANNELS = new Set([
  'torrent:details',
  'library:get',
  'presence:status',
  'presence:set',
  'history:size',
  'ui:set-window-appearance'
])
/** Their arguments can hold sign-in details for a plugin, under any name. */
const HIDDEN_ARGS_CHANNELS = new Set(['plugins:set-options'])

/**
 * `ipcMain.handle`, logged: each call with its arguments, how long it took, and how it failed (an `{ ok: false }`
 * answer or a throw). Answers themselves aren't logged; they're large and carry stream URLs.
 */
export function handle(channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, async (event, ...args) => {
    const quiet = QUIET_CHANNELS.has(channel)
    if (!quiet) log.debug(`→ ${channel}(${HIDDEN_ARGS_CHANNELS.has(channel) ? '…' : describeArgs(args)})`)
    const started = performance.now()
    const took = () => `${Math.round(performance.now() - started)} ms`
    try {
      const result = await handler(event, ...args)
      const failure = failureOf(result)
      if (failure) log.warn(`✗ ${channel} failed after ${took()}: ${failure}`)
      else if (!quiet) log.debug(`← ${channel} in ${took()}`)
      return result
    } catch (err) {
      log.error(`✗ ${channel} threw after ${took()}:`, err)
      throw err
    }
  })
}

export const HEX_COLOR = /^#[0-9a-f]{6}$/i

/**
 * IPC is only accepted from our own top-level frame. Returns the check for `IpcDeps.assertTrustedSender`; it throws
 * (rejecting the renderer's promise) for anything else, including calls before the window exists.
 */
export function trustedSenderGuard(mainWindow: () => BrowserWindow | null): (event: IpcMainInvokeEvent) => void {
  return function assertTrustedSender(event) {
    const window = mainWindow()
    if (!window || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('Rejected IPC from untrusted sender')
    }
  }
}

/** A file name that's safe on every OS, from a torrent's (untrusted) name. */
export function safeFileName(name: string): string {
  const clean = name
    .replace(/[\p{Cc}<>:"/\\|?*]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 120)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean) || !clean ? 'album' : clean
}
