import { themes } from '@leonardschwier/leoforma/tokens'
import { describe, expect, it } from 'vitest'
import { gnomeAccentCss } from '../lib/gnomeAccent'

const LIBADWAITA = {
  blue: ['#3584e4', '#0461be', '#81d0ff'],
  teal: ['#2190a4', '#007184', '#7bdff4'],
  green: ['#3a944a', '#15772e', '#8de698'],
  yellow: ['#c88800', '#905300', '#ffc057'],
  orange: ['#ed5b00', '#b62200', '#ff9c5b'],
  red: ['#e62d42', '#c00023', '#ff888c'],
  pink: ['#d56199', '#a2326c', '#ffa0d8'],
  purple: ['#9141ac', '#8939a4', '#fba7ff'],
  slate: ['#6f8396', '#526678', '#bbd1e5']
} as const

const root = ':root[data-platform="gnome"]'
const rule = (selector: string, bg: string, color: string) => `${selector} { --accent-bg-color: ${bg}; --accent-color: ${color}; }`

describe('GNOME accent colors from Leoforma', () => {
  const lines = gnomeAccentCss(themes.adwaita).split('\n')

  it('has one light and one dark rule for the default and for every accent', () => {
    expect(lines).toHaveLength(2 + 2 * 8)
  })

  it('uses blue when the accent is not named', () => {
    expect(lines).toContain(rule(root, '#3584e4', '#0461be'))
    expect(lines).toContain(rule(`${root}[data-theme="dark"]`, '#3584e4', '#81d0ff'))
  })

  it.each(Object.entries(LIBADWAITA).filter(([name]) => name !== 'blue'))('keeps the libadwaita values of %s', (name, [bg, light, dark]) => {
    expect(lines).toContain(rule(`${root}[data-accent="${name}"]`, bg, light))
    expect(lines).toContain(rule(`${root}[data-theme="dark"][data-accent="${name}"]`, bg, dark))
  })
})
