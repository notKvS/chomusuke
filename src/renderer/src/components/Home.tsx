import { useEffect, useRef, useState } from 'react'
import type { Album, RecentAlbum, SearchAlbum } from '../../../shared/types'
import { isSingleSong } from '../songs'
import { ArtistLink } from './ArtistLink'
import { Card } from './Card'
import { HomeShelves } from './HomeShelves'
import { Icon } from './Icon'
import { Chomu } from './mascot/Chomu'
import './Home.css'

const GREETINGS: Array<[number, string, string]> = [
  [5, 'おはよう', 'Good morning'],
  [12, 'こんにちは', 'Good afternoon'],
  [18, 'こんばんは', 'Good evening'],
  [24, 'おやすみ…?', 'Up late, huh']
]
const LINES = [
  'What are we vibing to today?',
  'Chomusuke has warmed up the speakers for you.',
  'Pick something. Chomusuke’s ears are ready.',
  'Fresh tunes, crisp sound, zero ads. Nya.'
]

function Hero() {
  const hour = new Date().getHours()
  const [, jp, en] = GREETINGS.find(([until]) => hour < until) ?? GREETINGS[3]
  const line = LINES[new Date().getDate() % LINES.length]
  return (
    <section className="hero">
      <div className="hero__text">
        <p className="hero__jp">{jp}!</p>
        <h1 className="hero__title">{en} ✧</h1>
        <p className="hero__line">{line}</p>
      </div>
      <div className="hero__mascot">
        <Chomu mood={hour >= 23 || hour < 5 ? 'sleep' : 'happy'} size={190} />
      </div>
    </section>
  )
}

/** A card's subtitle: what it is and who by. */
function kindAndArtist(single: boolean, artist: string | undefined) {
  const kind = single ? 'Song' : 'Album'
  return {
    subtitle: (
      <>
        {kind} • {artist ? <ArtistLink name={artist} /> : 'Unknown artist'}
      </>
    ),
    subtitleText: `${kind} • ${artist ?? 'Unknown artist'}`
  }
}

/** Arrow buttons that page a horizontal row, each disabled at its end; hidden while everything fits. */
function useRowPaging() {
  const row = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ atStart: true, atEnd: true })

  useEffect(() => {
    const el = row.current
    if (!el) return
    const update = () =>
      setEdges({ atStart: el.scrollLeft <= 1, atEnd: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 })
    update()
    el.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])

  const page = (direction: 1 | -1) => {
    const el = row.current
    if (!el) return
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: direction * el.clientWidth * 0.9, behavior: smooth ? 'smooth' : 'auto' })
  }

  return { row, edges, page }
}

/** Albums opened this session, then those kept from earlier runs, in one row. */
function ListenAgain({ albums, onOpenAlbum, onOpenRecent }: Pick<Props, 'albums' | 'onOpenAlbum' | 'onOpenRecent'>) {
  const [recent, setRecent] = useState<RecentAlbum[]>([])
  const { row, edges, page } = useRowPaging()

  useEffect(() => {
    let current = true
    void window.chomusuke.getRecentAlbums().then(list => current && setRecent(list))
    return () => {
      current = false
    }
  }, [])

  const loaded = new Set(albums.map(album => album.infoHash))
  const earlier = recent.filter(album => !loaded.has(album.song.infoHash))
  const empty = albums.length === 0 && earlier.length === 0
  const fits = edges.atStart && edges.atEnd

  return (
    <section className="shelf" hidden={empty}>
      <div className="shelf__head">
        <div>
          <p className="shelf__eyebrow">Recently played</p>
          <h2 className="shelf__title">Listen again</h2>
        </div>
        {!fits && (
          <div className="shelf__arrows">
            <button
              type="button"
              className="icon-button"
              aria-label="Scroll back"
              disabled={edges.atStart}
              onClick={() => page(-1)}
            >
              <Icon name="back" size={20} />
            </button>
            <button
              type="button"
              className="icon-button"
              aria-label="Scroll forward"
              disabled={edges.atEnd}
              onClick={() => page(1)}
            >
              <Icon name="forward" size={20} />
            </button>
          </div>
        )}
      </div>
      <div className="shelf__row" ref={row}>
        {albums.map(album => (
          <Card
            key={album.infoHash}
            artwork={album.coverUrl}
            title={album.title}
            {...kindAndArtist(isSingleSong(album), album.artist)}
            onOpen={autoplay => onOpenAlbum(album.infoHash, autoplay)}
          />
        ))}
        {earlier.map(album => (
          <Card
            key={album.song.infoHash}
            artwork={album.coverUrl}
            title={album.title}
            {...kindAndArtist(album.single, album.artist)}
            onOpen={autoplay => onOpenRecent(album, autoplay)}
          />
        ))}
      </div>
    </section>
  )
}

interface Props {
  albums: Album[]
  onOpenAlbum: (infoHash: string, autoplay: boolean) => void
  onOpenRecent: (album: RecentAlbum, autoplay: boolean) => void
  onOpenSearchAlbum: (album: SearchAlbum, autoplay: boolean) => void
}

export function Home({ albums, onOpenAlbum, onOpenRecent, onOpenSearchAlbum }: Props) {
  return (
    <div className="page home">
      <Hero />
      <ListenAgain albums={albums} onOpenAlbum={onOpenAlbum} onOpenRecent={onOpenRecent} />
      <HomeShelves onOpenAlbum={onOpenSearchAlbum} />
    </div>
  )
}
