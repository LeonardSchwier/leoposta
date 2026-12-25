import { describe, it, expect } from 'vitest'
import { patchEventICS } from '../lib/icsPatch'

const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:STANDARD', 'DTSTART:19701025T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'END:STANDARD', 'END:VTIMEZONE']
const series = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//EN', ...VTZ,
  'BEGIN:VEVENT', 'UID:s1', 'DTSTAMP:20260101T000000Z',
  'DTSTART;TZID=Europe/Berlin:20260105T090000', 'DTEND;TZID=Europe/Berlin:20260105T093000',
  'RRULE:FREQ=WEEKLY;COUNT=10', 'EXDATE;TZID=Europe/Berlin:20260119T090000',
  'SUMMARY:Standup', 'CATEGORIES:work', 'ORGANIZER:mailto:boss@x.test',
  'ATTENDEE;CN=Ann;PARTSTAT=ACCEPTED:mailto:ann@x.test',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT10M', 'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT', 'UID:s1', 'RECURRENCE-ID;TZID=Europe/Berlin:20260112T090000', 'DTSTART;TZID=Europe/Berlin:20260112T100000', 'DTEND;TZID=Europe/Berlin:20260112T103000', 'SUMMARY:Standup (late)', 'END:VEVENT',
  'END:VCALENDAR', ''
].join('\r\n')

const occ = { occurrenceStart: '20260126T080000Z', start: '20260126T080000Z', end: '20260126T083000Z' }

describe('patchEventICS', () => {
  it('renaming one occurrence keeps the series start, TZID, RRULE, EXDATE, overrides, alarms and other properties', () => {
    const out = patchEventICS(series, 's1', { ...occ, summary: 'Daily sync', location: '', description: '', attendees: ['ann@x.test'], allDay: false })!
    expect(out).toContain('DTSTART;TZID=Europe/Berlin:20260105T090000')
    expect(out).toContain('DTEND;TZID=Europe/Berlin:20260105T093000')
    for (const keep of ['RRULE:FREQ=WEEKLY;COUNT=10', 'EXDATE;TZID=Europe/Berlin:20260119T090000', 'BEGIN:VTIMEZONE', 'CATEGORIES:work', 'ORGANIZER:mailto:boss@x.test',
      'ATTENDEE;CN=Ann;PARTSTAT=ACCEPTED:mailto:ann@x.test', 'DESCRIPTION:Reminder', 'TRIGGER:-PT10M', 'RECURRENCE-ID;TZID=Europe/Berlin:20260112T090000', 'SUMMARY:Standup (late)']) {
      expect(out).toContain(keep)
    }
    expect(out).toContain('SUMMARY:Daily sync')
    expect(out).not.toContain('SUMMARY:Standup\r\n')
    expect(out).toContain('SEQUENCE:1')
    expect(out.match(/^BEGIN:VEVENT/gm)).toHaveLength(2)
    expect(out.match(/^DTSTAMP/gm)).toHaveLength(1)
  })
  it('moving an occurrence by an hour moves the series by an hour in its own zone', () => {
    const out = patchEventICS(series, 's1', { summary: 'Standup', location: '', description: '', allDay: false, occurrenceStart: occ.occurrenceStart, start: '20260126T090000Z', end: '20260126T100000Z' })!
    expect(out).toContain('DTSTART;TZID=Europe/Berlin:20260105T100000')
    expect(out).toContain('DTEND;TZID=Europe/Berlin:20260105T110000')
  })
  it('all-day: moving by two days shifts the DATE values', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'DTSTART;VALUE=DATE:20260310', 'DTEND;VALUE=DATE:20260312', 'SUMMARY:Trip', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    const out = patchEventICS(ics, 'a', { summary: 'Trip', location: '', description: '', allDay: true, occurrenceStart: '20260310', start: '20260312', end: '20260315' })!
    expect(out).toContain('DTSTART;VALUE=DATE:20260312')
    expect(out).toContain('DTEND;VALUE=DATE:20260315')
  })
  it('timed -> all-day writes DATE values; text is escaped; a missing VEVENT gives null', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:t', 'DTSTART:20260310T100000Z', 'DURATION:PT1H', 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
    const out = patchEventICS(ics, 't', { summary: 'a, b; c', location: 'l\nm', description: '', allDay: true, occurrenceStart: '20260310T100000Z', start: '20260310', end: '20260311' })!
    expect(out).toContain('DTSTART;VALUE=DATE:20260310')
    expect(out).toContain('DTEND;VALUE=DATE:20260311')
    expect(out).not.toContain('DURATION')
    expect(out).toContain('SUMMARY:a\\, b\\; c')
    expect(out).toContain('LOCATION:l\\nm')
    expect(patchEventICS(ics, 'other', { summary: '', location: '', description: '', allDay: false, occurrenceStart: '', start: '20260310T100000Z', end: '20260310T110000Z' })).toBeNull()
  })
})

const BERLIN = ';TZID=Europe/Berlin'
const vcal = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', 'UID:u', ...e, 'END:VEVENT']), 'END:VCALENDAR', ''].join('\r\n')
const event = (ics: string, i: number) => ics.split('BEGIN:VEVENT')[i + 1].split('END:VEVENT')[0]
const base = { summary: 'Standup', location: '', description: '', allDay: false }
const daily = [`DTSTART${BERLIN}:20260105T090000`, `DTEND${BERLIN}:20260105T093000`, 'RRULE:FREQ=DAILY;COUNT=20', 'SUMMARY:Standup']

describe('patchEventICS: moving a series moves its exceptions', () => {
  const ics = vcal(
    [...daily, `EXDATE${BERLIN}:20260107T090000,20260108T090000`, 'EXDATE:20260109T080000Z'],
    [`RECURRENCE-ID${BERLIN}:20260110T090000`, `DTSTART${BERLIN}:20260110T140000`, `DTEND${BERLIN}:20260110T143000`, 'SUMMARY:Moved'],
    [`RECURRENCE-ID${BERLIN}:20260111T090000`, `DTSTART${BERLIN}:20260111T090000`, `DTEND${BERLIN}:20260111T093000`, 'SUMMARY:Renamed']
  )
  const out = patchEventICS(ics, 'u', { ...base, occurrenceStart: '20260106T080000Z', start: '20260106T090000Z', end: '20260106T093000Z', recurrenceId: '20260106T080000Z' })!

  it('shifts EXDATE so deleted dates stay deleted', () => {
    expect(event(out, 0)).toContain(`DTSTART${BERLIN}:20260105T100000`)
    expect(event(out, 0)).toContain(`EXDATE${BERLIN}:20260107T100000,20260108T100000`)
    expect(event(out, 0)).toContain(`EXDATE${BERLIN}:20260109T100000`)
  })
  it('shifts RECURRENCE-ID so a moved date is not shown twice; its own time stays', () => {
    expect(event(out, 1)).toContain(`RECURRENCE-ID${BERLIN}:20260110T100000`)
    expect(event(out, 1)).toContain(`DTSTART${BERLIN}:20260110T140000`)
  })
  it('an override that never had its own time follows the series', () => {
    expect(event(out, 2)).toContain(`RECURRENCE-ID${BERLIN}:20260111T100000`)
    expect(event(out, 2)).toContain(`DTSTART${BERLIN}:20260111T100000`)
    expect(event(out, 2)).toContain(`DTEND${BERLIN}:20260111T103000`)
  })
  it('making the series all-day from a later date keeps the earlier dates and turns exceptions into dates', () => {
    const allDay = patchEventICS(ics, 'u', { ...base, allDay: true, occurrenceStart: '20260106T080000Z', start: '20260106', end: '20260107', recurrenceId: '20260106T080000Z' })!
    expect(event(allDay, 0)).toContain('DTSTART;VALUE=DATE:20260105')
    expect(event(allDay, 0)).toContain('DTEND;VALUE=DATE:20260106')
    expect(event(allDay, 0)).toContain('EXDATE;VALUE=DATE:20260107,20260108')
    expect(event(allDay, 1)).toContain('RECURRENCE-ID;VALUE=DATE:20260110')
  })
})

describe('patchEventICS: daylight saving', () => {
  it('keeps the chosen wall time when an event moves across the change', () => {
    const ics = vcal([`DTSTART${BERLIN}:20260328T100000`, `DTEND${BERLIN}:20260328T110000`, 'SUMMARY:Brunch'])
    const out = patchEventICS(ics, 'u', { ...base, occurrenceStart: '20260328T090000Z', start: '20260330T080000Z', end: '20260330T090000Z' })!
    expect(out).toContain(`DTSTART${BERLIN}:20260330T100000`)
    expect(out).toContain(`DTEND${BERLIN}:20260330T110000`)
  })
})

describe('patchEventICS: an occurrence with its own override', () => {
  const ics = vcal(daily, [`RECURRENCE-ID${BERLIN}:20260110T090000`, `DTSTART${BERLIN}:20260110T140000`, `DTEND${BERLIN}:20260110T160000`, 'SUMMARY:Workshop', 'LOCATION:Lab'])
  const out = patchEventICS(ics, 'u', { summary: 'Workshop II', location: 'Hall', description: 'bring snacks', allDay: false, occurrenceStart: '20260110T130000Z', start: '20260110T140000Z', end: '20260110T160000Z', recurrenceId: '20260110T080000Z' })!

  it('changes the clicked date', () => {
    expect(event(out, 1)).toContain('SUMMARY:Workshop II')
    expect(event(out, 1)).toContain('LOCATION:Hall')
    expect(event(out, 1)).toContain(`DTSTART${BERLIN}:20260110T150000`)
    expect(event(out, 1)).toContain(`DTEND${BERLIN}:20260110T170000`)
    expect(event(out, 1)).toContain(`RECURRENCE-ID${BERLIN}:20260110T090000`)
  })
  it('leaves the series alone', () => {
    expect(event(out, 0)).toBe(event(ics, 0))
  })
})

describe('patchEventICS: attendees with a name', () => {
  it('writes the address into mailto and the name into CN', () => {
    const ics = vcal(['DTSTART:20260310T100000Z', 'DTEND:20260310T110000Z', 'SUMMARY:x'])
    const out = patchEventICS(ics, 'u', { ...base, attendees: ['Bob <bob@example.test>', '"Muster, Erika" <erika@example.test>'], occurrenceStart: '20260310T100000Z', start: '20260310T100000Z', end: '20260310T110000Z' })!.replace(/\r\n /g, '')
    expect(out).toContain('ATTENDEE;CN=Bob;RSVP=TRUE:mailto:bob@example.test')
    expect(out).toContain('ATTENDEE;CN="Muster, Erika";RSVP=TRUE:mailto:erika@example.test')
  })
})
