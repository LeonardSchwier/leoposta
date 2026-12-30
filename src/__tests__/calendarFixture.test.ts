import { describe, expect, it } from 'vitest'
import { calendarDate, calendarZone } from '../../tests/e2e-real/calendar-day'

describe('calendar fixtures use the browser calendar day', () => {
  it('uses the same Berlin zone as the calendar journeys', () => {
    expect(calendarZone).toBe('Europe/Berlin')
  })

  it.each([
    ['2026-12-30T22:59:59Z', 2026, 12, 30, 3],
    ['2026-12-30T23:00:00Z', 2026, 12, 31, 4],
    ['2023-12-31T23:30:00Z', 2024, 1, 1, 1],
    ['2024-02-28T23:30:00Z', 2024, 2, 29, 4],
    ['2024-02-29T23:15:00Z', 2024, 3, 1, 5],
    ['2026-06-30T21:59:59Z', 2026, 6, 30, 2],
    ['2026-06-30T22:00:00Z', 2026, 7, 1, 3],
    ['2026-03-29T01:30:00Z', 2026, 3, 29, 0],
    ['2026-10-25T01:30:00Z', 2026, 10, 25, 0],
  ] as const)('maps %s to the local day of the displayed calendar', (instant, year, month, day, weekday) => {
    const date = calendarDate(new Date(instant))
    expect([date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getDay()])
      .toEqual([year, month, day, weekday])
    expect([date.getHours(), date.getMinutes(), date.getSeconds(), date.getMilliseconds()])
      .toEqual([12, 0, 0, 0])
  })
})
