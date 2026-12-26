import { dateToIcsDate, eventRange, fmtISODate, isAllDay, localToIcsUtc, type CalEventLike } from './calendarView'

export const SNAP_MINUTES = 15
export const DRAG_THRESHOLD_PX = 5

export interface Shift { days: number, minutes: number, mode: 'move' | 'resize' }

export const snapMinutes = (pixels: number, hourPx: number) => Math.round(pixels / hourPx * 60 / SNAP_MINUTES) * SNAP_MINUTES

const moved = (d: Date, days: number, minutes: number) =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes() + minutes)

const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`

export function shiftedTimes(ev: CalEventLike, shift: Shift): { start: string, end: string, allDay: boolean } | null {
  const r = eventRange(ev)
  if (!r || (shift.days === 0 && shift.minutes === 0)) return null
  const allDay = isAllDay(ev)
  if (allDay) {
    if (shift.mode === 'resize' || shift.days === 0) return null
    return { start: dateToIcsDate(fmtISODate(moved(r.start, shift.days, 0))), end: dateToIcsDate(fmtISODate(moved(r.end, shift.days, 0))), allDay }
  }
  const start = shift.mode === 'resize' ? r.start : moved(r.start, shift.days, shift.minutes)
  let end = shift.mode === 'move' ? new Date(start.getTime() + r.end.getTime() - r.start.getTime()) : moved(r.end, shift.days, shift.minutes)
  if (shift.mode === 'resize') {
    const shortest = moved(r.start, 0, SNAP_MINUTES)
    if (end < shortest) end = shortest
    if (end.getTime() === r.end.getTime()) return null
  }
  const ics = (d: Date) => localToIcsUtc(fmtISODate(d), hhmm(d))
  return { start: ics(start), end: ics(end), allDay }
}

export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}
