import { describe, it, expect } from 'vitest'
import { dueAt, takeNew, mergeSources, type ReminderSource } from '../lib/reminders'
import { reminderOf, setReminder } from '../lib/icsPatch'
import { reminderChoices, reminderFor } from '../lib/reminderChoices'

const at = (h: number, m = 0) => Date.UTC(2030, 4, 6, h, m)
const event = (extra = {}): ReminderSource => ({ email: 'erika@example.test', calendar: 'c', events: [{ calendar: 'c', uid: 'u', summary: 'Meet', start: '20300506T100000Z', end: '20300506T110000Z', alarms: [{ offset: -900 }], ...extra }] })

function memory(): Storage {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) } } as Storage
}

describe('due reminders', () => {
  it('is due from the trigger until the event is over', () => {
    expect(dueAt([event()], at(9, 44))).toHaveLength(0)
    expect(dueAt([event()], at(9, 45))).toHaveLength(1)
    expect(dueAt([event()], at(10, 59))).toHaveLength(1)
    expect(dueAt([event()], at(11, 1))).toHaveLength(0)
  })

  it('knows absolute triggers and triggers from the end', () => {
    expect(dueAt([event({ alarms: [{ at: '20300506T080000Z' }] })], at(8))).toHaveLength(1)
    expect(dueAt([event({ alarms: [{ offset: -600, fromEnd: true }] })], at(10, 49))).toHaveLength(0)
    expect(dueAt([event({ alarms: [{ offset: -600, fromEnd: true }] })], at(10, 50))).toHaveLength(1)
  })

  it('is shown once, and again after the event moved', () => {
    const storage = memory()
    expect(takeNew([event()], at(9, 50), storage)).toHaveLength(1)
    expect(takeNew([event()], at(9, 51), storage)).toHaveLength(0)
    expect(takeNew([event({ start: '20300506T100500Z' })], at(9, 52), storage)).toHaveLength(1)
  })
})

const ics = (...alarms: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:u', 'DTSTART:20300506T100000Z', ...alarms, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
const alarm = (trigger: string, action = 'DISPLAY') => ['BEGIN:VALARM', `ACTION:${action}`, `TRIGGER${trigger}`, 'END:VALARM']

describe('the reminder of an event', () => {
  it('reads none, one and what it cannot show', () => {
    expect(reminderOf(ics(), 'u')).toBe('')
    expect(reminderOf(ics(...alarm(':-PT15M')), 'u')).toBe(-900)
    expect(reminderOf(ics(...alarm(':-P1DT15H')), 'u')).toBe(-140400)
    expect(reminderOf(ics(...alarm(';VALUE=DATE-TIME:20300506T080000Z')), 'u')).toBe('keep')
    expect(reminderOf(ics(...alarm(':-PT5M'), ...alarm(':-PT1H')), 'u')).toBe('keep')
    expect(reminderOf(ics(...alarm(':-PT5M', 'EMAIL')), 'u')).toBe('')
  })

  it('replaces the shown alarms and keeps mail alarms', () => {
    const out = setReminder(ics(...alarm(':-PT5M'), ...alarm(':-PT1H', 'EMAIL')), 'u', -86400)
    expect(out).toContain('TRIGGER:-P1D')
    expect(out).toContain('ACTION:EMAIL')
    expect(out).not.toContain('-PT5M')
    expect(reminderOf(out, 'u')).toBe(-86400)
    expect(setReminder(out, 'u', '')).not.toContain('ACTION:DISPLAY')
    expect(setReminder(ics(), 'u', 0)).toContain('TRIGGER:PT0M')
    expect(setReminder(ics(), 'u', 32400)).toContain('TRIGGER:PT9H')
  })

  it('offers what is set elsewhere so saving does not change it', () => {
    expect(reminderChoices(false, 'keep').at(-1)?.value).toBe('keep')
    expect(reminderChoices(false, -420).at(-1)?.value).toBe(-420)
    expect(reminderChoices(true, '').map((c) => c.value)).toContain(32400)
  })
})

describe('loading and editing', () => {
  it('keeps what was read before for a calendar or account that fails', () => {
    const other = { ...event(), calendar: 'd' }
    expect(mergeSources([event(), other], [{ ...event(), events: null }, { ...other, events: [] }])).toEqual([event(), { ...other, events: [] }])
    expect(mergeSources([event(), other], [{ email: 'erika@example.test', calendar: '', events: null }])).toHaveLength(2)
  })

  it('alerts once for the same event in two calendars', () => {
    expect(dueAt([event(), { ...event(), calendar: 'd' }], at(9, 50))).toHaveLength(1)
  })

  it('counts whole days of all-day reminders on the local calendar', () => {
    const source = event({ allDay: true, start: '20300331', end: '20300401', alarms: [{ offset: -54000 }] })
    const due = new Date(2030, 2, 30, 9).getTime()
    expect(dueAt([source], due - 1)).toHaveLength(0)
    expect(dueAt([source], due)).toHaveLength(1)
  })

  it('keeps the reminder meaningful when All day is toggled', () => {
    expect(reminderFor(true, -900)).toBe(32400)
    expect(reminderFor(false, 32400)).toBe(-900)
    expect(reminderFor(true, '')).toBe('')
    expect(reminderFor(false, 'keep')).toBe('keep')
  })
})

it('delivers an end alarm on the next poll', () => {
  const end = event({ alarms: [{ fromEnd: true, offset: 0 }] })
  expect(dueAt([end], at(11) + 4999)).toHaveLength(1)
  expect(dueAt([end], at(12, 1))).toHaveLength(0)
})

it('shares an absolute trigger across occurrences and reloads', () => {
  const storage = memory()
  const alarms = [{ at: '20300506T080000Z' }]
  const first = event({ alarms })
  const next = event({ alarms, start: '20300507T100000Z', end: '20300507T110000Z' })
  expect(takeNew([first, next], at(8), storage)).toHaveLength(1)
  expect(takeNew([next], at(8, 1), storage)).toHaveLength(0)
})
