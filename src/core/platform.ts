// The OS work core needs, supplied by whoever runs it: Node fs and electron-log on desktop, Tauri on the phone.

export interface Logger {
  debug(...params: unknown[]): void
  info(...params: unknown[]): void
  warn(...params: unknown[]): void
  error(...params: unknown[]): void
}

export interface FileStore {
  /** The file's text, or undefined when it doesn't exist. Any other failure throws, so a broken disk isn't mistaken for a first run. */
  readText(path: string): Promise<string | undefined>
  /** Readable only by the user where the OS supports it: these files hold API keys and listening history. */
  writeText(path: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  copy(from: string, to: string): Promise<void>
  /** Creates missing parents too. */
  makeDir(path: string): Promise<void>
  /** No error when the file is already gone. */
  remove(path: string): Promise<void>
}

export interface Platform {
  files: FileStore
  logger(scope: string): Logger
  /** Where HTTP goes; defaults to the global fetch. The phone supplies Tauri's so requests aren't bound by browser CORS. */
  fetch?: typeof fetch
}

let installed: Platform | undefined

export function installPlatform(platform: Platform): void {
  installed = platform
}

export function installedPlatform(): Platform | undefined {
  return installed
}

export function files(): FileStore {
  if (!installed) throw new Error('No file store installed: call installPlatform() at startup')
  return installed.files
}

export function platformFetch(): typeof fetch {
  return installed?.fetch ?? globalThis.fetch
}
