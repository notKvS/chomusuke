import { installedPlatform, type Logger } from './platform.ts'

type Level = keyof Logger

/**
 * A logger tagged with `scope`. Modules create theirs at load time, before the platform is installed, so each call
 * looks the platform up then. Until it exists (tests, early startup) only problems are printed.
 */
export function logger(scope: string): Logger {
  const write =
    (level: Level) =>
    (...params: unknown[]) => {
      const platform = installedPlatform()
      if (platform) platform.logger(scope)[level](...params)
      else if (level === 'warn' || level === 'error') console[level](`[${scope}]`, ...params)
    }
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') }
}
