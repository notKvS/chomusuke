// Just enough path handling for the app's own files. Paths come from the OS as is (backslashes on Windows), and
// both Windows and the phone accept '/' between parts, so joining always uses '/'.

const SEPARATORS_AT_END = /[\\/]+$/
const SEPARATORS_AT_START = /^[\\/]+/

export function joinPath(...parts: string[]): string {
  return parts.reduce(
    (joined, part) => `${joined.replace(SEPARATORS_AT_END, '')}/${part.replace(SEPARATORS_AT_START, '')}`
  )
}

const lastSeparator = (path: string): number => Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))

export const dirName = (path: string): string => path.slice(0, Math.max(lastSeparator(path), 0))

export const baseName = (path: string): string => path.slice(lastSeparator(path) + 1)
