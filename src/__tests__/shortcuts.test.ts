import { describe, it, expect } from 'vitest'
import { globalShortcut, SHORTCUT_GROUPS, modalOpen } from '../lib/shortcuts'

const k = (key: string, mods: { ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean } = {}) =>
  ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('globalShortcut', () => {
  it("'?' opens the keyboard shortcuts, not the palette", () => {
    expect(globalShortcut(k('?'), false)).toBe('help')
  })
  it("'?' while typing (search box, palette input, Compose) is just a character", () => {
    expect(globalShortcut(k('?'), true)).toBeNull()
  })
  it("Ctrl+? opens the keyboard shortcuts like in GNOME apps, also while typing; Alt+? does not", () => {
    expect(globalShortcut(k('?', { ctrlKey: true, shiftKey: true }), false)).toBe('help')
    expect(globalShortcut(k('?', { ctrlKey: true, shiftKey: true }), true)).toBe('help')
    expect(globalShortcut(k('?', { altKey: true }), false)).toBeNull()
  })
  it('Ctrl/Cmd+K opens the palette, also while typing', () => {
    expect(globalShortcut(k('k', { ctrlKey: true }), false)).toBe('palette')
    expect(globalShortcut(k('K', { metaKey: true }), true)).toBe('palette')
    expect(globalShortcut(k('k'), false)).toBeNull()
  })
  it('Ctrl/Cmd+, opens the preferences, also while typing; a plain comma is text', () => {
    expect(globalShortcut(k(',', { ctrlKey: true }), false)).toBe('preferences')
    expect(globalShortcut(k(',', { metaKey: true }), true)).toBe('preferences')
    expect(globalShortcut(k(','), false)).toBeNull()
  })
  it('F10 opens the main menu; with a modifier it does not', () => {
    expect(globalShortcut(k('F10'), false)).toBe('menu')
    expect(globalShortcut(k('F10'), true)).toBe('menu')
    expect(globalShortcut(k('F10', { shiftKey: true }), false)).toBeNull()
    expect(globalShortcut(k('F10', { ctrlKey: true }), false)).toBeNull()
  })
})

describe('SHORTCUT_GROUPS (the Keyboard Shortcuts window)', () => {
  const all = SHORTCUT_GROUPS.flatMap((g) => g.shortcuts)
  const keysOf = (label: string) => all.find((s) => s.label === label)?.keys

  it('groups the shortcuts under General, Mail and Compose', () => {
    expect(SHORTCUT_GROUPS.map((g) => g.title)).toEqual(['General', 'Mail', 'Compose'])
    for (const g of SHORTCUT_GROUPS) expect(g.shortcuts.length).toBeGreaterThan(0)
  })

  it('names the global shortcuts that globalShortcut handles', () => {
    expect(keysOf('Command palette')).toEqual([['Ctrl', 'K']])
    expect(keysOf('Main menu')).toEqual([['F10']])
    expect(keysOf('Preferences')).toEqual([['Ctrl', ',']])
    expect(keysOf('Keyboard shortcuts')).toEqual([['?'], ['Ctrl', '?']])
  })

  it('lists the mail keys the app handles', () => {
    expect(keysOf('New message')).toEqual([['N'], ['C'], ['Ctrl', 'N']])
    expect(keysOf('Reply')).toEqual([['R']])
    expect(keysOf('Send')).toEqual([['Ctrl', 'Enter']])
  })

  it('every label is unique and every shortcut has at least one key', () => {
    expect(new Set(all.map((s) => s.label)).size).toBe(all.length)
    for (const s of all) {
      expect(s.keys.length, s.label).toBeGreaterThan(0)
      for (const combo of s.keys) expect(combo.length, s.label).toBeGreaterThan(0)
    }
  })
})

describe('modalOpen', () => {
  it('is true while any modal dialog is in the page, whoever opened it', () => {
    const doc = (found: boolean) => ({ querySelector: (sel: string) => (found && sel === '[aria-modal="true"]' ? ({} as Element) : null) })
    expect(modalOpen(doc(true))).toBe(true)
    expect(modalOpen(doc(false))).toBe(false)
  })
})
