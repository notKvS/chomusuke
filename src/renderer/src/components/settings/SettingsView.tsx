import type { ReactNode } from 'react'
import type { SettingsSection } from '../../navigation'
import type { AppearanceControls } from '../../theme/useAppearance'
import type { Ratings } from '../../useRatings'
import { Icon, type IconName } from '../Icon'
import { AppearanceSettings } from './AppearanceSettings'
import { BackupSettings } from './BackupSettings'
import { GeneralSettings } from './GeneralSettings'
import { SharingSettings } from './SharingSettings'
import { ChartsSettings, PluginsSettings } from './SourcesSettings'
import { UpdateSettings } from './UpdateSettings'
import './SettingsView.css'

export type { SettingsSection }

const SECTIONS: Array<[SettingsSection, string]> = [
  ['general', 'General'],
  ['appearance', 'Appearance'],
  ['charts', 'Charts'],
  ['plugins', 'Plugins'],
  ['sharing', 'Sharing & storage'],
  ['backup', 'Backup'],
  ['updates', 'Updates']
]

/** A section's name, for its page's heading (the phone's top bar on the phone). */
export const SECTION_TITLES = Object.fromEntries(SECTIONS) as Record<SettingsSection, string>

/** The list's rows: an icon and a line on what each section holds. */
const SECTION_ROWS: Record<SettingsSection, { icon: IconName; blurb: string }> = {
  general: { icon: 'tune', blurb: 'Search suggestions, keyboard and closing the window' },
  appearance: { icon: 'palette', blurb: 'Themes, colours, background and effects' },
  charts: { icon: 'nowPlaying', blurb: 'Where Explore’s top lists come from' },
  plugins: { icon: 'plugin', blurb: 'The sources that find and play music' },
  sharing: { icon: 'peers', blurb: 'History, seeding, streamed music and Discord' },
  backup: { icon: 'download', blurb: 'Save or import your likes, saved albums and looks' },
  updates: { icon: 'info', blurb: 'This version and new ones' }
}

export function SettingsView({
  section,
  onSection,
  looks,
  ratings,
  onOpenAlbum
}: {
  /** None: the list of sections. */
  section?: SettingsSection
  /** Opens a section, or the list with none. */
  onSection: (section?: SettingsSection) => void
  looks: AppearanceControls
  ratings: Ratings
  onOpenAlbum: (infoHash: string) => void
}) {
  if (!section) {
    return (
      <div className="page settings">
        <h1 className="search__title">Settings</h1>
        <ul className="settings__list">
          {SECTIONS.map(([id, label]) => (
            <li key={id}>
              <button type="button" className="settings__row" onClick={() => onSection(id)}>
                <span className="settings__row-icon">
                  <Icon name={SECTION_ROWS[id].icon} size={22} />
                </span>
                <span className="settings__row-text">
                  <span className="settings__row-label">{label}</span>
                  <span className="settings__row-blurb">
                    {id === 'general' && window.chomusuke.platform === 'android'
                      ? 'Search suggestions'
                      : SECTION_ROWS[id].blurb}
                  </span>
                </span>
                <Icon name="forward" size={18} className="settings__row-go" />
              </button>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  let body: ReactNode
  switch (section) {
    case 'general':
      body = <GeneralSettings />
      break
    case 'appearance':
      body = <AppearanceSettings controls={looks} />
      break
    case 'charts':
      body = <ChartsSettings />
      break
    case 'plugins':
      body = <PluginsSettings />
      break
    case 'sharing':
      body = <SharingSettings onOpenAlbum={onOpenAlbum} />
      break
    case 'backup':
      body = <BackupSettings ratings={ratings} looks={looks} />
      break
    case 'updates':
      body = <UpdateSettings />
      break
  }

  return (
    <div className="page settings">
      {/* The phone's top bar already names the section and has a back button, so it hides this. */}
      <header className="settings__head">
        <button type="button" className="settings__back" onClick={() => onSection()}>
          <Icon name="back" size={18} />
          Settings
        </button>
        <h1 className="search__title">{SECTION_TITLES[section]}</h1>
      </header>
      <div className="settings__panel">{body}</div>
    </div>
  )
}
