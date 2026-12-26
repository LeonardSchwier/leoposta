import { describe, it, expect } from 'vitest'
import { shiftedTimes, snapMinutes, dayDiff } from '../lib/dragEvent'
import { localToIcsUtc } from '../lib/calendarView'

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
  it('does nothing without a change', () => {
    expect(shiftedTimes(ev, { days: 0, minutes: 0, mode: 'move' })).toBeNull()
    expect(dayDiff('2026-03-28', '2026-03-30')).toBe(2)
  })
})
