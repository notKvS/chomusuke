export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const s = Math.floor(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`
}

/** `text` cut to at most `max` characters plus “…”, at a word break when one is near. */
export function ellipsize(text: string, max: number): string {
  if (text.length <= max) return text
  let cut = text.slice(0, max)
  const space = cut.lastIndexOf(' ')
  if (text[max] !== ' ' && space > max / 2) cut = cut.slice(0, space)
  return `${cut.trimEnd()}…`
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}

export const formatSpeed = (bytesPerSecond: number): string => `${formatBytes(Math.round(bytesPerSecond))}/s`

export const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`
