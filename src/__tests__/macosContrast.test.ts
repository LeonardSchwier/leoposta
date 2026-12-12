import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/styles/macos.css', 'utf8')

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

const LIGHT = ':root[data-platform="macos"]'
const DARK = ':root[data-platform="macos"][data-color-scheme="dark"]'
const ACCENTS = ['multicolor', 'blue', 'purple', 'pink', 'red', 'orange', 'yellow', 'green', 'graphite']
const DEFAULT_ACCENTS = ['multicolor', 'blue']

describe('macOS accent text meets WCAG AA on the pane colours', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const accent of ACCENTS) {
      it(`${accent}, ${scheme}`, () => {
        const sel = scheme === 'light' ? LIGHT : DARK
        const base = block(sel)
        const light = block(LIGHT)
        const own = DEFAULT_ACCENTS.includes(accent) ? undefined : prop(block(`${sel}[data-accent="${accent}"]`), '--accent-text-color')
        const text = own ?? prop(base, '--accent-text-color') ?? prop(light, '--accent-text-color')
        const view = prop(base, '--control-background-color') ?? prop(light, '--control-background-color')
        const win = prop(base, '--window-background-color') ?? prop(light, '--window-background-color')
        const side = prop(base, '--sidebar-background-color') ?? prop(light, '--sidebar-background-color')
        expect(text && view && win && side).toBeTruthy()
        for (const [name, bg] of [['list', view], ['window', win], ['sidebar', side]] as const) {
          expect(ratio(text!, bg!), `accent text on the ${name}`).toBeGreaterThanOrEqual(4.5)
        }
      })
    }
  }
})

describe('macOS status text meets WCAG AA', () => {
  for (const scheme of ['light', 'dark'] as const) {
    for (const name of ['--danger-text-color', '--success-text-color', '--warn-text-color', '--link-color']) {
      it(`${name}, ${scheme}`, () => {
        const sel = scheme === 'light' ? LIGHT : DARK
        const c = prop(block(sel), name) ?? prop(block(LIGHT), name)
        const view = prop(block(sel), '--control-background-color') ?? prop(block(LIGHT), '--control-background-color')
        expect(ratio(c!, view!)).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
})
