import { describe, it, expect } from 'vitest'
import { shiftedTimes, snapMinutes, dayDiff } from '../lib/dragEvent'
import { localToIcsUtc } from '../lib/calendarView'
import { addOverride, dragRefusal, patchEventICS, removeOccurrence } from '../lib/icsPatch'

const ev = { start: '20260310T090000', end: '20260310T100000' }

describe('dragging an event', () => {
  it('snaps to quarter hours', () => {
    expect([snapMinutes(13, 48), snapMinutes(-30, 48), snapMinutes(5, 48)]).toEqual([15, -30, 0])
  })
  it('moves start and end together, in local time', () => {
    expect(shiftedTimes(ev, { days: 2, minutes: 90, mode: 'move' })).toEqual({ start: localToIcsUtc('2026-03-12', '10:30'), end: localToIcsUtc('2026-03-12', '11:30'), allDay: false })
  })
  it('keeps the clock time across the summer time change', () => {
    expect(shiftedTimes(ev, { days: 30, minutes: 0, mode: 'move' })?.start).toBe(localToIcsUtc('2026-04-09', '09:00'))
  })
  it('resizes only the end and never below a quarter hour', () => {
    expect(shiftedTimes(ev, { days: 0, minutes: 30, mode: 'resize' })?.end).toBe(localToIcsUtc('2026-03-10', '10:30'))
    expect(shiftedTimes(ev, { days: 0, minutes: -600, mode: 'resize' })).toEqual({ start: localToIcsUtc('2026-03-10', '09:00'), end: localToIcsUtc('2026-03-10', '09:15'), allDay: false })
  })
  it('moves an all-day span by whole days only', () => {
    const trip = { start: '20260310', end: '20260313', allDay: true }
    expect(shiftedTimes(trip, { days: -1, minutes: 45, mode: 'move' })).toEqual({ start: '20260309', end: '20260312', allDay: true })
    expect(shiftedTimes(trip, { days: 0, minutes: 45, mode: 'move' })).toBeNull()
  })
  it('rewrites only the times', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:a', 'DTSTART:20260310T090000Z', 'DTEND:20260310T100000Z', 'SUMMARY;LANGUAGE=de:Termin', 'LOCATION;ALTREP="cid:x":Raum', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
    const out = patchEventICS(ics, 'a', { summary: '', location: '', description: '', timesOnly: true, allDay: false, occurrenceStart: '20260310T090000Z', start: '20260311T090000Z', end: '20260311T100000Z' })!
    expect(out).toContain('DTSTART:20260311T090000Z')
    expect(out).toContain('SUMMARY;LANGUAGE=de:Termin')
    expect(out).toContain('LOCATION;ALTREP="cid:x":Raum')
  })
  it('refuses meetings and ranged series', () => {
    expect(dragRefusal('BEGIN:VEVENT\r\nATTENDEE:urn:uuid:room\r\nEND:VEVENT')).toContain('meeting')
    expect(dragRefusal('BEGIN:VEVENT\r\nRECURRENCE-ID;RANGE=THISANDFUTURE:20260310T090000Z\r\nEND:VEVENT')).toContain('editor')
    expect(dragRefusal('BEGIN:VEVENT\r\nSUMMARY:x\r\nEND:VEVENT')).toBeNull()
  })
  it('does nothing without a change', () => {
    expect(shiftedTimes(ev, { days: 0, minutes: 0, mode: 'move' })).toBeNull()
    expect(dayDiff('2026-03-28', '2026-03-30')).toBe(2)
  })
})

describe('series that cannot safely be changed one date at a time', () => {
  const resource = (...props: string[]) => [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:x', 'DTSTART;TZID=Europe/Berlin:20270210T090000',
    'DTEND;TZID=Europe/Berlin:20270210T093000', 'SUMMARY:Hours', ...props, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')

  it.each([
    ['RDATE;TZID=Europe/Berlin:20270210T170000'],
    ['RDATE;VALUE=PERIOD:20270210T170000Z/PT1H'],
    ['EXDATE;TZID=Europe/Berlin:20270212T090000'],
    ['RRULE:FREQ=DAILY;COUNT=3', 'RDATE;TZID=Europe/Berlin:20270210T170000'],
    ['END:VEVENT', 'BEGIN:VEVENT', 'UID:x', 'RECURRENCE-ID:20270210T160000Z', 'DTSTART:20270210T170000Z'],
  ])('refuses dragging and occurrence patches for %s', (...props) => {
    const source = resource(...props)
    expect(dragRefusal(source)).toBeTruthy()
    expect(addOverride(source, 'x', '20270210T160000Z')).toBeNull()
    expect(removeOccurrence(source, 'x', '20270210T160000Z')).toBeNull()
    expect(patchEventICS(source, 'x', {
      summary: 'Unsafe', location: '', description: '', allDay: false,
      occurrenceStart: '20270210T160000Z', start: '20270210T170000Z', end: '20270210T173000Z',
    })).toBeNull()
  })

  it('keeps ordinary weekly exceptions editable even when a time zone contains extra dates', () => {
    const source = resource('RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20270224T090000')
      .replace('BEGIN:VEVENT', 'BEGIN:VTIMEZONE\r\nBEGIN:STANDARD\r\nRDATE:20271031T030000\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT')
    expect(dragRefusal(source)).toBeNull()
    expect(addOverride(source, 'x', '20270217T080000Z')).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20270217T090000')
    expect(removeOccurrence(source, 'x', '20270217T080000Z')).toContain('EXDATE;TZID=Europe/Berlin:20270217T090000')
  })
})
