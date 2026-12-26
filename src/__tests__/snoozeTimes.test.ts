import { describe, it, expect } from 'vitest'
import { snoozePresets, isSnoozedFolder } from '../lib/snoozeTimes'

const times = (now: Date) => snoozePresets(now).map((p) => [p.label, p.until.getDate(), p.until.getHours(), p.until.getMinutes()])

describe('snooze times', () => {
  it('offers in three hours, tomorrow morning and next Monday', () => {
    expect(times(new Date(2026, 0, 7, 10, 30, 45))).toEqual([['In 3 hours', 7, 13, 30], ['Tomorrow morning', 8, 8, 0], ['Next Monday', 12, 8, 0]])
  })

  it('means the Monday after, when today is Monday or Sunday', () => {
    expect(times(new Date(2026, 0, 5, 7, 0))[2]).toEqual(['Next Monday', 12, 8, 0])
    expect(times(new Date(2026, 0, 11, 23, 0))[2]).toEqual(['Next Monday', 12, 8, 0])
  })

  it('knows the Snoozed folder in both server layouts', () => {
    expect([isSnoozedFolder('Snoozed'), isSnoozedFolder('INBOX.Snoozed'), isSnoozedFolder('INBOX/snoozed'), isSnoozedFolder('Snoozed stuff'), isSnoozedFolder('INBOX')]).toEqual([true, true, true, false, false])
  })
})
