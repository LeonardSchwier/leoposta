import { describe, expect, it } from 'vitest'
import contract from '../../docs/contracts/mail-shortcuts.json'
import { globalShortcut, SHORTCUT_GROUPS } from '../lib/shortcuts'

describe('shared mail shortcut contract', () => {
  it('matches every Linux help row and key combination in order', () => {
    expect(contract.version).toBe(1)
    expect(SHORTCUT_GROUPS.flatMap(group => group.shortcuts)).toEqual(
      contract.shortcuts.map(({ label, keys }) => ({ label, keys }))
    )
  })

  it('dispatches the documented global keys while leaving a typed question mark alone', () => {
    const commands = new Map([
      ['keyboard.palette', 'palette'],
      ['keyboard.menu', 'menu'],
      ['keyboard.preferences', 'preferences'],
      ['keyboard.shortcuts', 'help'],
    ])
    for (const [id, action] of commands) {
      const bindings = contract.shortcuts.find(row => row.id === id)?.keys
      expect(bindings, id).toBeDefined()
      for (const keys of bindings!) {
        const key = keys[keys.length - 1]
        const command = keys.includes('Ctrl')
        const event = { key, ctrlKey: command, metaKey: false, altKey: false }
        expect(globalShortcut(event, false), keys.join('+')).toBe(action)
        const expected = key === '?' && !command ? null : action
        expect(globalShortcut(event, true), keys.join('+')).toBe(expected)
        if (command) {
          expect(globalShortcut({ ...event, ctrlKey: false, metaKey: true }, true)).toBe(action)
        }
      }
    }
    expect(globalShortcut({ key: '?', ctrlKey: false, metaKey: false, altKey: false }, true)).toBeNull()
  })
})
