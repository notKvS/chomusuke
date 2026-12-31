import { app, type BrowserWindow, Menu, nativeImage, Tray } from 'electron'
import type { TrayCommand } from '../shared/types.ts'

/**
 * The icon in the notification area (menu bar on macOS) while "close to tray" is on: it brings the window back,
 * controls playback while the window is hidden, and quits.
 */
export class AppTray {
  private tray: Tray | null = null
  private readonly iconPath: string
  private readonly window: () => BrowserWindow | null

  constructor(iconPath: string, window: () => BrowserWindow | null) {
    this.iconPath = iconPath
    this.window = window
  }

  setEnabled(enabled: boolean): void {
    if (enabled && !this.tray) this.tray = this.create()
    else if (!enabled && this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  show(): void {
    const win = this.window()
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  private create(): Tray {
    const image = nativeImage.createFromPath(this.iconPath)
    // The .ico holds a small size for Windows; elsewhere the large PNG is scaled to fit the menu bar or panel.
    const tray = new Tray(process.platform === 'win32' ? image : image.resize({ width: 16, height: 16 }))
    tray.setToolTip('Chomusuke')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Chomusuke', click: () => this.show() },
        { type: 'separator' },
        { label: 'Play / Pause', click: () => this.send('toggle') },
        { label: 'Next', click: () => this.send('next') },
        { label: 'Previous', click: () => this.send('previous') },
        { type: 'separator' },
        { label: 'Quit Chomusuke', click: () => app.quit() }
      ])
    )
    tray.on('click', () => this.show())
    return tray
  }

  private send(command: TrayCommand): void {
    const contents = this.window()?.webContents
    if (contents && !contents.isDestroyed()) contents.send('tray:command', command)
  }
}
