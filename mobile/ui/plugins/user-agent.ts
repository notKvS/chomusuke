/** Plugins were written against desktop Chromium; some sites send a mobile or WebView client elsewhere or refuse it. */
const FALLBACK_MAJOR = 140

/** The desktop Chrome User-Agent that plugins send by default, with the web view's own Chrome major version. */
export function desktopUserAgent(webViewUserAgent: string): string {
  const major = /\bChrome\/(\d{2,3})\./.exec(webViewUserAgent)?.[1] ?? FALLBACK_MAJOR
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}
