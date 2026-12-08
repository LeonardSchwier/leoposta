import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ICONS, iconUrl, type IconName } from '../lib/icons'

const ROOT = 'src/assets/icons'
const ADWAITA = `${ROOT}/adwaita`
const IDK = `${ROOT}/gnome-idk`
const svgs = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.svg'))

describe('icons (docs/design/native-ui.md §10)', () => {
  it('every logical name resolves to a shipped file', () => {
    for (const name of Object.keys(ICONS) as IconName[]) {
      expect(iconUrl(name), name).not.toBe('')
      expect(existsSync(`${ROOT}/${ICONS[name]}.svg`), name).toBe(true)
    }
  })

  it('has an icon for every mailbox, app view and row state the layout shows', () => {
    for (const name of ['inbox', 'send', 'edit', 'archive', 'junk', 'trash', 'outbox', 'scheduled', 'calendar', 'contacts', 'folder', 'expander', 'settings', 'compose', 'starred', 'unstarred', 'attachment'] as const) {
      expect(ICONS[name], name).toBeTruthy()
    }
  })

  it('ships the licence and attribution next to the Adwaita icons', () => {
    const notice = readFileSync(`${ADWAITA}/LICENSE.md`, 'utf8')
    expect(notice).toMatch(/GNOME Project/)
    expect(notice).toMatch(/CC-BY-SA-3\.0-US/)
    expect(existsSync(`${ADWAITA}/COPYING`)).toBe(true)
    expect(existsSync(`${ADWAITA}/COPYING_CCBYSA3`)).toBe(true)
    expect(readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')).toMatch(/src\/assets\/icons\/adwaita/)
    expect(readFileSync('LICENSE', 'utf8')).not.toMatch(/adwaita/i)
  })

  it('ships the CC0 notice next to the GNOME Icon Development Kit icons', () => {
    const notice = readFileSync(`${IDK}/LICENSE.md`, 'utf8')
    expect(notice).toMatch(/Icon Development Kit/)
    expect(notice).toMatch(/CC0-1\.0/)
    expect(notice).toMatch(/[0-9a-f]{40}/)
    expect(readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')).toMatch(/src\/assets\/icons\/gnome-idk/)
  })

  it('ships no icon that is not used', () => {
    const used = new Set(Object.values(ICONS).map((p) => `${p}.svg`))
    for (const dir of ['adwaita', 'gnome-idk']) {
      for (const f of svgs(`${ROOT}/${dir}`)) expect(used.has(`${dir}/${f}`), `${dir}/${f}`).toBe(true)
    }
  })

  it('the icon files are plain SVG without scripts', () => {
    for (const dir of [ADWAITA, IDK]) {
      for (const f of svgs(dir)) {
        const svg = readFileSync(`${dir}/${f}`, 'utf8')
        expect(svg, f).toMatch(/<svg[\s>]/)
        expect(svg, f).not.toMatch(/<script|on[a-z]+=|href=["'](?!#)/i)
      }
    }
  })
})
