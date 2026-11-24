// Stands in for Node's `path` in builds for the phone's webview: parse-torrent imports it only to join a torrent's
// file names, which never touches the disk.
import { joinPath } from '../paths.ts'

export const sep = '/'
export const join = (...parts: string[]): string => joinPath(...parts)

export default { sep, join }
