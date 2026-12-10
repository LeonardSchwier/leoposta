import { describe, it, expect } from 'vitest'
import { yearGrid } from '../lib/calendarView'

describe('yearGrid', () => {
  it('has 31 rows of 12 months; days a month does not have are empty', () => {
    const g = yearGrid(2026)
    expect(g).toHaveLength(31)
    expect(g.every((row) => row.length === 12)).toBe(true)
    expect(g[0][0]).toMatchObject({ dateStr: '2026-01-01', weekday: 4 })
    expect(g[30][11]).toMatchObject({ dateStr: '2026-12-31' })
    expect(g[28][1]).toBeNull()
    expect(g[29][1]).toBeNull()
    expect(g[30][3]).toBeNull()
  })
  it('knows leap years and weekdays (0 = Sunday)', () => {
    expect(yearGrid(2028)[28][1]).toMatchObject({ dateStr: '2028-02-29' })
    expect(yearGrid(2027)[28][1]).toBeNull()
    expect(yearGrid(2026)[0].map((c) => c && c.weekday)).toEqual([4, 0, 0, 3, 5, 1, 3, 6, 2, 4, 0, 2])
  })
})

import { yearBars } from '../lib/calendarView'

const allDay = (summary: string, start: string, endExclusive: string) => ({ summary, uid: summary, start, end: endExclusive, allDay: true })

describe('yearBars', () => {
  it('an all-day event of two or more days is one bar per month it touches; a single day is not a bar', () => {
    const bars = yearBars([allDay('Trip', '20260314', '20260317'), allDay('One day', '20260320', '20260321'), allDay('Overnight stay', '20260905', '20260907')], 2026)
    expect(bars.map((b) => [b.ev.summary, b.month, b.startDay, b.endDay])).toEqual([['Trip', 2, 14, 16], ['Overnight stay', 8, 5, 6]])
  })

  it('splits at month ends, with every part keeping the same event', () => {
    const bars = yearBars([allDay('Holiday', '20260828', '20260903')], 2026)
    expect(bars.map((b) => [b.month, b.startDay, b.endDay])).toEqual([[7, 28, 31], [8, 1, 2]])
    expect(new Set(bars.map((b) => b.ev.summary))).toEqual(new Set(['Holiday']))
  })

  it('splits at the year ends and ignores events outside the year', () => {
    const bars = yearBars([allDay('New Year', '20261230', '20270103'), allDay('Last year', '20251220', '20251224'), allDay('From last year', '20251230', '20260103')], 2026)
    expect(bars.map((b) => [b.ev.summary, b.month, b.startDay, b.endDay])).toEqual([['From last year', 0, 1, 2], ['New Year', 11, 30, 31]])
  })

  it('overlapping bars in one month take different lanes, and the month knows how many lanes it needs', () => {
    const bars = yearBars([allDay('A', '20260310', '20260315'), allDay('B', '20260312', '20260318'), allDay('C', '20260316', '20260319')], 2026).filter((b) => b.month === 2)
    expect(bars.map((b) => [b.ev.summary, b.lane, b.lanes])).toEqual([['A', 0, 2], ['B', 1, 2], ['C', 0, 2]])
  })

  it('timed events and events without a usable date are not bars; the end of a date-only event is exclusive', () => {
    expect(yearBars([{ summary: 'Timed', start: '20260310T090000Z', end: '20260312T090000Z', allDay: false }, { summary: 'Broken', start: 'nope', allDay: true }, allDay('Zero', '20260310', '20260310'), allDay('Missing end', '20260310', '')], 2026)).toEqual([])
  })

  it('takes linear time in the number of events', async () => {
    const { linearTime } = await import('./linearTime')
    const t = linearTime((n) => {
      const events = Array.from({ length: n / 10 }, (_, i) => allDay(`E${i}`, '20260310', '20260312'))
      return () => yearBars(events, 2026)
    }, { n: 4000 })
    expect(t.ok, t.detail).toBe(true)
  })
})
