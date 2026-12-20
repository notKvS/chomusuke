import type { Album, SearchAlbum } from '../../shared/types'

/** A result that is one song, not an album: a chart song, or one its plugin marks as a song. It plays in place. */
export const isSong = (album: SearchAlbum): boolean => album.chart === 'song' || album.kind === 'song'

/** A loaded album that is one streamed song. */
export const isSingleSong = (album: Album): boolean => album.source === 'http' && album.tracks.length === 1
