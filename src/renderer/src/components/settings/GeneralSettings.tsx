import { useState } from 'react'
import {
  clearRecentSearches,
  recentSearches,
  searchSuggestionsEnabled,
  setSearchSuggestionsEnabled
} from '../../search-history'
import { SEEK_STEPS, seekStep, setSeekStep } from '../../seek-step'
import { useLibrary } from '../../useLibrary'
import { Select } from '../controls/Select'
import { SettingRow } from '../controls/SettingRow'
import { Switch } from '../controls/Switch'

function SearchSettings() {
  const [enabled, setEnabled] = useState(searchSuggestionsEnabled)
  const [count, setCount] = useState(() => recentSearches().length)

  return (
    <section className="shelf">
      <h2 className="shelf__title">Search</h2>
      <div className="sharing">
        <SettingRow
          title="Suggest recent searches"
          hint="Shows what you searched for before while you type in the search box. They stay on this device; turning this off forgets them."
        >
          <Switch
            checked={enabled}
            label="Suggest recent searches"
            onChange={next => {
              setSearchSuggestionsEnabled(next)
              setEnabled(next)
              if (!next) setCount(0)
            }}
          />
        </SettingRow>
        <SettingRow title="Recent searches" hint="Forget the searches suggested so far." off={!enabled}>
          <button
            type="button"
            className="pill-button"
            disabled={count === 0}
            onClick={() => {
              clearRecentSearches()
              setCount(0)
            }}
          >
            {count === 0 ? 'Nothing to clear' : `Clear ${count} ${count === 1 ? 'search' : 'searches'}`}
          </button>
        </SettingRow>
      </div>
    </section>
  )
}

function KeyboardSettings() {
  const [step, setStep] = useState(seekStep)
  return (
    <section className="shelf">
      <h2 className="shelf__title">Keyboard</h2>
      <div className="sharing">
        <SettingRow
          title="Seek with ← and →"
          hint="How far the arrow keys move through the song. Space plays and pauses; Alt+← and Alt+→ go back and forward between pages."
        >
          <Select
            value={String(step)}
            onChange={value => {
              setSeekStep(Number(value))
              setStep(Number(value))
            }}
            label="Seek with the arrow keys"
            options={SEEK_STEPS.map(seconds => ({ value: String(seconds), label: `${seconds} seconds` }))}
          />
        </SettingRow>
      </div>
    </section>
  )
}

function WindowSettings() {
  const { library, apply } = useLibrary()
  if (!library) return null
  const place = window.chomusuke.platform === 'darwin' ? 'menu bar' : 'tray'
  return (
    <section className="shelf">
      <h2 className="shelf__title">Window</h2>
      <div className="sharing">
        <SettingRow
          title="Keep playing when the window is closed"
          hint={`Closing the window hides it and the music keeps playing. Open it again from the ${place} icon, which also has play/pause, next, previous and Quit.`}
        >
          <Switch
            checked={library.sharing.closeToTray}
            label="Keep playing when the window is closed"
            onChange={closeToTray => void window.chomusuke.setSharing({ ...library.sharing, closeToTray }).then(apply)}
          />
        </SettingRow>
      </div>
    </section>
  )
}

/** Search suggestions everywhere; the keyboard and the window only where there are some (not on the phone). */
export function GeneralSettings() {
  const desktop = window.chomusuke.platform !== 'android'
  return (
    <>
      <SearchSettings />
      {desktop && <KeyboardSettings />}
      {desktop && <WindowSettings />}
    </>
  )
}
