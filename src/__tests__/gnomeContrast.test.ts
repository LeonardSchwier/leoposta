// @vitest-environment node
// Text on the accent and accent-coloured text in the GNOME skin meet WCAG AA
// for every libadwaita accent, light and dark (src/styles/gnome.css).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/styles/gnome.css', 'utf8')

function block(selector: string): string {
  const i = css.indexOf(selector + ' {')
  if (i < 0) return ''
  return css.slice(i, css.indexOf('}', i))
}
function prop(b: string, name: string): string | undefined {
  return new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(b)?.[1]
}
function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

const LIGHT = ':root[data-platform="gnome"]'
const DARK = ':root[data-platform="gnome"][data-color-scheme="dark"]'
const ACCENTS = ['blue', 'teal', 'green', 'yellow', 'orange', 'red', 'pink', 'purple', 'slate']

describe('GNOME accents meet WCAG AA as text and under text', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const accent of ACCENTS) {
      it(`${accent}, ${scheme}`, () => {
        const base = block(scheme === 'light' ? LIGHT : DARK)
        const light = block(LIGHT)
        const sel = (scheme === 'light' ? LIGHT : DARK) + `[data-accent="${accent}"]`
        const accentColor = (accent === 'blue' ? undefined : prop(block(sel), '--accent-color')) ?? prop(base, '--accent-color') ?? prop(light, '--accent-color')
        const onAccent = prop(base, '--on-accent-text-color') ?? prop(light, '--on-accent-text-color')
        const view = prop(base, '--view-bg-color')!
        const win = prop(base, '--window-bg-color')!
        expect(accentColor && onAccent && view && win).toBeTruthy()
        expect(ratio(onAccent!, accentColor!), 'text on the accent').toBeGreaterThanOrEqual(4.5)
        expect(ratio(accentColor!, view), 'accent text on the view').toBeGreaterThanOrEqual(4.5)
        expect(ratio(accentColor!, win), 'accent text on the window').toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})
