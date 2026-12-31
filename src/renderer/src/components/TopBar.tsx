import { type FormEvent, useState } from 'react'
import { looksLikeSource } from '../source'
import { Icon } from './Icon'
import { AnimatedLogo } from './mascot/AnimatedLogo'
import { useSearchSuggestions } from './SearchSuggestions'
import { WindowControls } from './WindowControls'
import './TopBar.css'

interface Props {
  onSubmit: (input: string) => void
  onHome: () => void
  playing: boolean
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onForward: () => void
}

/**
 * Logo, back/forward and the search box, which also takes magnet links, info hashes and torrent URLs (sent to
 * `onSubmit` either way; the caller decides). Doubles as the window's drag region.
 */
export function TopBar({ onSubmit, onHome, playing, canGoBack, canGoForward, onBack, onForward }: Props) {
  const [value, setValue] = useState('')
  const suggestions = useSearchSuggestions(value, query => {
    setValue(query)
    onSubmit(query)
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const input = value.trim()
    if (!input) return
    suggestions.close()
    onSubmit(input)
    // Keep a search query visible like a search box does; links are one-shot.
    if (looksLikeSource(input)) setValue('')
  }

  return (
    <header className={`topbar${window.chomusuke.platform === 'darwin' ? ' topbar--mac' : ''}`}>
      <AnimatedLogo playing={playing} onHome={onHome} />
      <div className="history-nav">
        <button
          type="button"
          className="icon-button"
          onClick={onBack}
          disabled={!canGoBack}
          aria-label="Back"
          title="Back (Alt+←)"
        >
          <Icon name="back" size={20} />
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={onForward}
          disabled={!canGoForward}
          aria-label="Forward"
          title="Forward (Alt+→)"
        >
          <Icon name="forward" size={20} />
        </button>
      </div>
      <form className="source-form" onSubmit={submit}>
        <Icon name="search" className="source-form__icon" />
        <input
          value={value}
          onChange={e => setValue(e.target.value)}
          placeholder="Search songs, artists, albums… or paste a magnet  (=^･ω･^=)"
          spellCheck={false}
          autoComplete="off"
          maxLength={8192}
          aria-label="Search or paste a torrent link"
          {...suggestions.inputProps}
        />
        {value && (
          <button type="button" className="icon-button" onClick={() => setValue('')} aria-label="Clear">
            <Icon name="close" size={20} />
          </button>
        )}
        {suggestions.list}
      </form>
      <WindowControls />
    </header>
  )
}
