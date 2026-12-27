import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  computeTheme,
  DEFAULT_APPEARANCE,
  matchingPreset,
  PRESETS,
  presetAppearance,
  randomAppearance,
  sanitizeAppearance,
  withPoster
} from './appearance.ts'
import { contrast, hexToRgb, hslToRgb, onColor, rgbToHex, rgbToHsl } from './color.ts'

test('colour conversions round-trip', () => {
  for (const hex of ['#ff5c8a', '#8a6bff', '#000000', '#ffffff', '#3f9e6b']) {
    assert.equal(rgbToHex(hslToRgb(rgbToHsl(hexToRgb(hex)))), hex)
  }
  assert.ok(contrast([255, 255, 255], [0, 0, 0]) > 20)
  assert.deepEqual(onColor(hexToRgb('#ff5c8a')), [255, 255, 255]) // white on Night Violet's pink
  assert.notDeepEqual(onColor(hexToRgb('#ffd25c')), [255, 255, 255]) // dark text on yellow
})

const nightViolet = presetAppearance(PRESETS.find(preset => preset.id === 'night-violet') ?? PRESETS[0])

test('the default theme is the icon: orange and white on pure black', () => {
  const { tokens, attributes } = computeTheme(DEFAULT_APPEARANCE)
  assert.equal(matchingPreset(DEFAULT_APPEARANCE)?.id, 'chomusuke')
  assert.equal(tokens['--bg'], '#000000')
  assert.equal(tokens['--accent'], '#ff5a4d')
  assert.equal(tokens['--accent-2'], '#ff9f1c')
  for (const token of ['--surface', '--surface-raised', '--text']) {
    const [r, g, b] = hexToRgb(tokens[token])
    assert.ok(r === g && g === b, `${token} is a neutral grey: ${tokens[token]}`)
  }
  assert.equal(attributes['data-bg'], 'solid')
  assert.equal(attributes['data-btn-style'], 'solid')
})

test('Night Violet keeps the original palette', () => {
  const { tokens, attributes } = computeTheme(nightViolet)
  assert.equal(tokens['--accent'], '#ff5c8a')
  assert.equal(tokens['--accent-rgb'], '255 92 138')
  assert.equal(tokens['--btn-radius'], '62.4375rem')
  assert.equal(tokens['--radius'], '1rem')
  assert.equal(attributes['data-surface'], 'classic')
  // Background stays a deep violet close to the hand-picked #0d0a1a.
  const [r, g, b] = hexToRgb(tokens['--bg'])
  assert.ok(Math.abs(r - 13) <= 4 && Math.abs(g - 10) <= 4 && Math.abs(b - 26) <= 6, tokens['--bg'])
})

test('light mode flips the canvas and overlays', () => {
  const { tokens, titleBar } = computeTheme({ ...DEFAULT_APPEARANCE, mode: 'light' })
  assert.ok(contrast(hexToRgb(tokens['--bg']), [255, 255, 255]) < 1.2, 'light background')
  assert.ok(contrast(hexToRgb(tokens['--text']), hexToRgb(tokens['--bg'])) > 10, 'readable text')
  assert.notEqual(tokens['--ink-rgb'], '255 255 255')
  assert.equal(titleBar.color, tokens['--bg'])
})

test('AMOLED mode puts readable text on pure black', () => {
  const { tokens, attributes, titleBar } = computeTheme({ ...DEFAULT_APPEARANCE, mode: 'amoled' })
  assert.equal(tokens['--bg'], '#000000')
  assert.equal(titleBar.color, '#000000')
  assert.equal(tokens['--ink-rgb'], '255 255 255')
  assert.ok(contrast(hexToRgb(tokens['--text']), hexToRgb(tokens['--bg'])) > 15, 'readable text')
  assert.equal(attributes['data-mode'], 'amoled')
})

test('glow 0 turns glows off; frosted is stronger than glass', () => {
  assert.equal(computeTheme({ ...DEFAULT_APPEARANCE, glow: 0 }).tokens['--glow'], 'none')
  assert.equal(computeTheme({ ...DEFAULT_APPEARANCE, glow: 0 }).tokens['--glow-strong'], 'none')
  assert.match(computeTheme(nightViolet).tokens['--glow-strong'], /^0 0 1rem .*, 0 0 2.5rem /)
  const glass = computeTheme({ ...DEFAULT_APPEARANCE, surface: 'glass' }).tokens
  const frosted = computeTheme({ ...DEFAULT_APPEARANCE, surface: 'frosted' }).tokens
  assert.ok(Number(frosted['--panel-alpha']) > Number(glass['--panel-alpha']))
  assert.ok(Number.parseInt(frosted['--panel-blur'], 10) > Number.parseInt(glass['--panel-blur'], 10))
})

test('sanitizeAppearance keeps valid values and repairs the rest', () => {
  const clean = sanitizeAppearance({
    accent: '#3EC7FF',
    mode: 'light',
    radius: 999,
    uiScale: 10,
    surface: 'chrome',
    font: 'serif',
    particles: 'confetti',
    extra: '<script>'
  })
  assert.equal(clean.accent, '#3ec7ff')
  assert.equal(clean.mode, 'light')
  assert.equal(clean.radius, 28)
  assert.equal(clean.uiScale, 80)
  assert.equal(clean.surface, DEFAULT_APPEARANCE.surface)
  assert.equal(clean.font, 'serif')
  assert.equal(clean.particles, DEFAULT_APPEARANCE.particles)
  assert.equal(clean.seekThumb, DEFAULT_APPEARANCE.seekThumb)
  assert.equal(sanitizeAppearance({ seekThumb: 'dot' }).seekThumb, 'dot')
  assert.equal(sanitizeAppearance({ seekThumb: 'rocket' }).seekThumb, DEFAULT_APPEARANCE.seekThumb)
  assert.equal('extra' in clean, false)
  assert.deepEqual(sanitizeAppearance('not json'), DEFAULT_APPEARANCE)
  assert.equal(sanitizeAppearance({ accent: 'red; background: url(x)' }).accent, DEFAULT_APPEARANCE.accent)
})

test('sanitizeAppearance carries over the old sakura settings', () => {
  assert.equal(sanitizeAppearance({ sakura: false, petals: 30 }).particles, 'off')
  assert.equal(sanitizeAppearance({ sakura: true, petals: 30 }).particles, 'sakura')
  assert.equal(sanitizeAppearance({ sakura: true, petals: 30 }).particleCount, 30)
  assert.equal(sanitizeAppearance({ particles: 'snow', particleCount: 99 }).particleCount, 40)
})

test('presets are valid and recognised', () => {
  for (const preset of PRESETS) {
    const values = presetAppearance(preset)
    assert.deepEqual(sanitizeAppearance(values), values, preset.id)
    assert.equal(matchingPreset(values)?.id, preset.id)
  }
  for (let i = 0; i < 20; i++) {
    const random = randomAppearance()
    assert.deepEqual(sanitizeAppearance(random), random)
  }
})

test('the Album Cover theme takes the cover’s colours, and is AMOLED black without one', () => {
  const albumCover = presetAppearance(PRESETS.find(p => p.id === 'album-cover') ?? PRESETS[0])
  assert.equal(albumCover.followPoster, true)
  assert.equal(matchingPreset(albumCover)?.id, 'album-cover')
  const poster = { accent: '#ff0000', accent2: '#00ff00' }
  const shown = withPoster(albumCover, poster)
  assert.equal(shown.accent, '#ff0000')
  assert.equal(shown.accent2, '#00ff00')
  assert.equal(shown.mode, 'dark')
  assert.equal(withPoster(albumCover, null).mode, 'amoled')
  assert.equal(withPoster(DEFAULT_APPEARANCE, poster), DEFAULT_APPEARANCE)
  assert.equal(sanitizeAppearance({ followPoster: 'yes' }).followPoster, false)
})
