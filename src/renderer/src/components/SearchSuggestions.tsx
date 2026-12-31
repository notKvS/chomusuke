import { type KeyboardEvent, useEffect, useId, useState } from 'react'
import { matchSearches, recentSearches, searchSuggestionsEnabled } from '../search-history'
import { Icon } from './Icon'
import './SearchSuggestions.css'

/**
 * Recent searches under a search field while it has focus: ↑/↓ choose one, Enter or a click searches it, Escape
 * closes the list. Spread `inputProps` on the field and render `list` inside its positioned form.
 */
export function useSearchSuggestions(value: string, onPick: (query: string) => void) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const id = useId()
  const items = open && searchSuggestionsEnabled() ? matchSearches(recentSearches(), value) : []
  const shown = items.length > 0

  // biome-ignore lint/correctness/useExhaustiveDependencies: typing starts the choice over
  useEffect(() => setActive(-1), [value])

  const close = () => {
    setOpen(false)
    setActive(-1)
  }
  const pick = (query: string) => {
    close()
    onPick(query)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!shown) {
      if (event.key === 'ArrowDown') setOpen(true)
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive(index => (index + 1) % items.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(index => (index <= 0 ? items.length - 1 : index - 1))
    } else if (event.key === 'Enter' && items[active]) {
      event.preventDefault()
      pick(items[active])
    } else if (event.key === 'Escape') close()
  }

  const inputProps = {
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-expanded': shown,
    'aria-controls': shown ? id : undefined,
    'aria-activedescendant': shown && active >= 0 ? `${id}-${active}` : undefined,
    onFocus: () => setOpen(true),
    onBlur: close,
    onKeyDown
  }

  const list = shown ? (
    <div className="search-suggestions" id={id} role="listbox" aria-label="Recent searches">
      {items.map((item, index) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: the field keeps focus and handles the keyboard (combobox)
        <div
          key={item}
          id={`${id}-${index}`}
          role="option"
          tabIndex={-1}
          aria-selected={index === active}
          className={`search-suggestions__item ${index === active ? 'is-active' : ''}`}
          // Keeps focus in the field, so the list doesn't close before the click lands.
          onMouseDown={event => event.preventDefault()}
          onClick={() => pick(item)}
        >
          <Icon name="history" size={16} />
          <span>{item}</span>
        </div>
      ))}
    </div>
  ) : null

  return { inputProps, list, close }
}
