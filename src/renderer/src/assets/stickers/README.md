# Character stickers

Stickers shown on empty and error screens and on the crash screen (`src/renderer/src/components/mascot/Sticker.tsx`).

Add your own artwork here as PNG, WebP, GIF, AVIF, JPEG or SVG (any letter case). A transparent background works best,
so prefer PNG, WebP or AVIF: JPEG has none and shows as a box. Animated GIF and WebP play. About 400 px tall is plenty;
any proportions work, and art wider than 15rem is scaled down.

| File | Used for |
|---|---|
| `aqua.png` | Search with no results, empty library, crash screen |
| `megumin.png` | Album that won't load, empty playlist, crash screen |
| `kazuma.png` | Search errors, sources switched off, nothing disliked, crash screen |
| `darkness.png` | No liked songs, crash screen |

A pose for one screen overrides the general one: `<character>-<pose>.png`, where pose is one of `search-empty`,
`search-error`, `no-sources`, `album-error`, `liked-empty`, `disliked-empty`, `playlist-empty`, `library-empty`, or
`crash` for the crash screen (e.g. `megumin-album-error.png`, `aqua-crash.webp`). The crash screen picks one of the
four characters at random. Any sticker that's missing falls back to Chomusuke.

Only add artwork you have the right to use and ship.
