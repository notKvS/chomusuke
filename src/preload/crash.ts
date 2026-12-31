import { contextBridge, ipcRenderer } from 'electron'
import type { CrashBridge } from '../shared/types'

// Bridge for the crash screen only (crash.html): what happened, and the three ways out.
const bridge: CrashBridge = {
  info: () => ipcRenderer.invoke('crash-screen:info'),
  share: () => ipcRenderer.invoke('crash-screen:share'),
  restart: () => ipcRenderer.invoke('crash-screen:restart'),
  quit: () => ipcRenderer.invoke('crash-screen:quit')
}
contextBridge.exposeInMainWorld('chomusukeCrash', bridge)
