import { type FormEvent, useState } from 'react'
import { Icon } from '../../../src/renderer/src/components/Icon'
import { looksLikeSource } from '../../../src/renderer/src/source'

interface Props {
  title: string
  /** The search page's query: the field starts open with it. */
  query?: string
  /** Gets a search or a magnet link, info hash or torrent URL; the caller decides. */
  onSubmit: (input: string) => void
  /** Shows a back arrow. */
  onBack?: () => void
  /** Shows a settings gear. */
  onSettings?: () => void
}

/** The page title with a search button, which opens the search field in its place. */
export function MobileTopBar({ title, query, onSubmit, onBack, onSettings }: Props) {
  const [searching, setSearching] = useState(query !== undefined)
  const [value, setValue] = useState(query ?? '')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = value.trim()
    if (!input) return
    onSubmit(input)
    // Keep a search query visible like a search box does; links are one-shot.
    if (looksLikeSource(input)) setValue('')
  }

  const close = () => {
    setValue('')
    setSearching(false)
  }

  return (
    <header className="m-topbar">
      {onBack && (
        <button type="button" className="icon-button" onClick={onBack} aria-label="Back">
          <Icon name="back" size={22} />
        </button>
      )}
      {searching ? (
        <form className="m-topbar__search" onSubmit={submit}>
          <input
            value={value}
            onChange={e => setValue(e.target.value)}
            placeholder="Search or paste a magnet"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            enterKeyHint="search"
            maxLength={8192}
            aria-label="Search or paste a torrent link"
            // biome-ignore lint/a11y/noAutofocus: an empty field appears because the user tapped search
            autoFocus={value === ''}
          />
          <button type="button" className="icon-button" onClick={close} aria-label="Close search">
            <Icon name="close" size={20} />
          </button>
        </form>
      ) : (
        <>
          <h1 className="m-topbar__title">{title}</h1>
          <button type="button" className="icon-button" onClick={() => setSearching(true)} aria-label="Search">
            <Icon name="search" size={22} />
          </button>
          {onSettings && (
            <button type="button" className="icon-button" onClick={onSettings} aria-label="Settings">
              <Icon name="settings" size={22} />
            </button>
          )}
        </>
      )}
    </header>
  )
}
