import { describe, it, expect } from 'vitest'
import { preferenceChanges, ruleLines } from '../lib/settingsChanges'

describe('preferenceChanges', () => {
  it('lists only what differs and marks weakened protections and grammar', () => {
    const found = preferenceChanges({ linkProtection: true, safeView: true, grammarCheck: false, undoSendSeconds: 30 }, { linkProtection: false, safeView: true, grammarCheck: true, undoSendSeconds: 10, unknown: 1 })
    expect(found.map((c) => [c.label, c.from, c.to, c.warning !== ''])).toEqual([
      ['Ask before opening links', 'on', 'off', true],
      ['Grammar check', 'off', 'on', true],
      ['Undo send, seconds', '30', '10', false],
    ])
  })
})

describe('ruleLines', () => {
  it('says what each rule does and marks the ones that move mail', () => {
    const move = { id: 'a', enabled: true, conditions: [{ field: 'subject', operator: 'contains', value: 'a' }], action: { type: 'move', value: 'Trash' } }
    expect(ruleLines([move, { ...move, enabled: false }, 7, {}])).toEqual([
      { text: 'When subject contains "a" → move to Trash', warning: true },
      { text: 'When subject contains "a" → move to Trash (switched off)', warning: false },
      { text: 'A rule that cannot be read', warning: false },
      { text: 'A rule that cannot be read', warning: false },
    ])
  })
})
