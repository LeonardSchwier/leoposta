import { describe, it, expect } from 'vitest'
import { timedBlocks, agendaDays } from '../lib/calendarView'

const ev = (id: string, start: string, end: string) => ({ id, start, end })
const short = (events: ReturnType<typeof ev>[], day: string) => timedBlocks(events, day).map((b) => [b.ev.id, b.top, b.height, b.lane, b.lanes])

describe('timedBlocks', () => {
  it('places events by local time and puts overlapping ones side by side', () => {
    const events = [ev('a', '20260310T090000', '20260310T103000'), ev('b', '20260310T100000', '20260310T110000'), ev('c', '20260310T110000', '20260310T120000')]
    expect(short(events, '2026-03-10')).toEqual([['a', 540, 90, 0, 2], ['b', 600, 60, 1, 2], ['c', 660, 60, 0, 1]])
  })
  it('keeps very short and late events visible and separate', () => {
    const events = [ev('a', '20260310T090000', '20260310T090000'), ev('b', '20260310T091500', '20260310T093000'), ev('late', '20260310T235000', '20260310T235500')]
    expect(short(events, '2026-03-10')).toEqual([['a', 540, 30, 0, 2], ['b', 555, 30, 1, 2], ['late', 1410, 30, 0, 1]])
  })
  it('clips an event that runs over midnight and leaves all-day events out', () => {
    const events = [ev('night', '20260310T230000', '20260311T020000'), ev('allday', '20260310', '20260311')]
    expect(short(events, '2026-03-10')).toEqual([['night', 1380, 60, 0, 1]])
    expect(short(events, '2026-03-11')).toEqual([['night', 0, 120, 0, 1]])
  })
})

describe('agendaDays', () => {
  it('lists only days with events in the next 30, all-day first', () => {
    const events = [ev('t', '20260310T090000', '20260310T100000'), ev('d', '20260310', '20260312'), ev('far', '20260420', '20260421'), ev('past', '20260301', '20260302')]
    expect(agendaDays(events, new Date(2026, 2, 10)).map((d) => [d.dateStr, d.events.map((e) => e.id)])).toEqual([['2026-03-10', ['d', 't']], ['2026-03-11', ['d']]])
  })
})
