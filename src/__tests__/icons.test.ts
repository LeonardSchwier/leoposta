// @vitest-environment node
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ICONS, iconUrl, type IconName } from '../lib/icons'

const DIR = 'src/assets/icons/adwaita'

describe('icons (docs/design/native-ui.md §10)', () => {
  it('every logical name resolves to a shipped file', () => {
    for (const name of Object.keys(ICONS) as IconName[]) {
      expect(iconUrl(name), name).not.toBe('')
      expect(existsSync(`${DIR}/${ICONS[name]}-symbolic.svg`), name).toBe(true)
    }
  })

  it('ships the licence and attribution next to the Adwaita icons', () => {
    const notice = readFileSync(`${DIR}/LICENSE.md`, 'utf8')
    expect(notice).toMatch(/GNOME Project/)
    expect(notice).toMatch(/CC-BY-SA-3\.0-US/)
    expect(existsSync(`${DIR}/COPYING`)).toBe(true)
    expect(existsSync(`${DIR}/COPYING_CCBYSA3`)).toBe(true)
    // Listed in the third-party notices; LICENSE stays the project's own MIT text.
    expect(readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')).toMatch(/src\/assets\/icons\/adwaita/)
    expect(readFileSync('LICENSE', 'utf8')).not.toMatch(/adwaita/i)
  })

  it('ships no icon that is not used', () => {
    const used = new Set(Object.values(ICONS).map((n) => `${n}-symbolic.svg`))
    for (const f of readdirSync(DIR).filter((f) => f.endsWith('.svg'))) expect(used.has(f), f).toBe(true)
  })

  it('the icon files are plain SVG without scripts', () => {
    for (const f of readdirSync(DIR).filter((f) => f.endsWith('.svg'))) {
      const svg = readFileSync(`${DIR}/${f}`, 'utf8')
      expect(svg, f).toMatch(/<svg[\s>]/)
      expect(svg, f).not.toMatch(/<script|on[a-z]+=|href="(?!#)/i)
    }
  })
})
