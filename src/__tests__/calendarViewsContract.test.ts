import { describe, expect, it } from 'vitest'
import contract from '../../docs/contracts/calendar-views.json'
import {
  agendaDays, eventOnDay, fmtISODate, icsToDate, icsToLocalParts, monthGrid, timedBlocks, weekDays, yearBars, yearGrid,
} from '../lib/calendarView'
import { shiftedTimes, snapMinutes } from '../lib/dragEvent'

const { events, focus, days, move, resize } = contract
const selected = icsToDate(focus)!
const event = (uid: string) => events.find(entry => entry.uid === uid)!
const wall = (value: string) => {
  const { date, time } = icsToLocalParts(value)
  return date.replaceAll('-', '') + 'T' + time.replace(':', '') + '00'
}

describe('shared calendar view contract', () => {
  it('starts on Monday, spans 42 consecutive dates and splits the trip across year columns', () => {
    expect(contract.version).toBe(1)
    const week = weekDays(selected)
    expect(week.map(day => day.getDay())).toEqual([1, 2, 3, 4, 5, 6, 0])
    expect(fmtISODate(week[0])).toBe(contract.weekStart)
    expect(fmtISODate(week[2])).toBe(focus)
    const cells = monthGrid(selected)
    expect(cells).toHaveLength(42)
    expect(cells[0].dateStr).toBe(contract.monthStart)
    expect(cells.at(-1)?.dateStr).toBe(contract.monthEnd)
    expect(cells.map(cell => cell.dateStr)).toEqual(Array.from({ length: 42 }, (_, day) =>
      fmtISODate(new Date(selected.getFullYear(), selected.getMonth(), 1 + day))))
    const year = yearGrid(selected.getFullYear())
    expect(year.flat().filter(Boolean)).toHaveLength(365)
    expect(year[27][1]?.dateStr).toBe(days[3].date)
    expect(year[28][1]).toBeNull()
    expect(year[0][2]?.dateStr).toBe(days[4].date)
    expect(yearBars(events, selected.getFullYear()).map(bar => [bar.ev.uid, bar.month, bar.startDay, bar.endDay]))
      .toEqual([['trip', 1, 10, 12], ['visit', 1, 28, 28], ['visit', 2, 1, 1]])
  })

  it('lists exactly the six occupied agenda days with all-day entries first and exclusive ends', () => {
    const agenda = agendaDays([...events].reverse(), selected)
    expect(agenda.map(day => ({ date: day.dateStr, uids: day.events.map(entry => entry.uid) }))).toEqual(days)
    expect(agenda.at(-1)?.dateStr).toBe(contract.agendaLast)
    expect(eventOnDay(event('briefing'), days[2].date)).toBe(false)
    expect(eventOnDay(event('trip'), '2027-02-13')).toBe(false)
    expect(eventOnDay(event('visit'), '2027-03-02')).toBe(false)
    expect(eventOnDay(event('outside'), '2027-03-12')).toBe(true)
  })

  it('gives overlapping meetings separate lanes and stops the late meeting at midnight', () => {
    const blocks = (date: string) => timedBlocks(events, date).map(({ ev, top, height, lane, lanes }) => [ev.uid, top, height, lane, lanes])
    expect(blocks(focus)).toEqual([['planning', 540, 90, 0, 2], ['call', 600, 60, 1, 2]])
    expect(blocks(days[1].date)).toEqual([['briefing', 1380, 60, 0, 1]])
    expect(blocks(days[2].date)).toEqual([])
  })

  it('moves both ends and then grows only the end by a quarter hour in local wall time', () => {
    let current = event(move.uid)
    for (const [mode, change] of [['move', move], ['resize', resize]] as const) {
      expect(current.uid).toBe(change.uid)
      const minutes = snapMinutes(change.minutes * 48 / 60, 48)
      expect(minutes).toBe(change.minutes)
      const result = shiftedTimes(current, { days: 0, minutes, mode })!
      expect(result.allDay).toBe(false)
      expect([wall(result.start), wall(result.end)]).toEqual([change.start, change.end])
      current = { ...current, start: result.start, end: result.end }
    }
  })
})
