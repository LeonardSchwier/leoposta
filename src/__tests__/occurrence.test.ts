import { describe, it, expect } from 'vitest'
import { addOverride, removeOccurrence, patchEventICS, hasOverride } from '../lib/icsPatch'
import { expandForRange } from '../../server/lib/ics.js'

const series = (start: string, end: string, extra: string[] = []) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:u', start, end, 'RRULE:FREQ=DAILY;COUNT=4', 'SUMMARY:Daily', ...extra, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
const titles = (ics: string) => expandForRange(ics).map((e: { start: string, summary: string }) => `${e.start.slice(0, 8)} ${e.summary}`)

const cases = [
  ['UTC', series('DTSTART:20300101T100000Z', 'DTEND:20300101T110000Z')],
  ['all-day', series('DTSTART;VALUE=DATE:20300101', 'DTEND;VALUE=DATE:20300102')],
  ['zoned', series('DTSTART;TZID=Europe/Berlin:20300101T100000', 'DTEND;TZID=Europe/Berlin:20300101T110000')],
  ['floating', series('DTSTART:20300101T100000', 'DTEND:20300101T110000')]
] as const

describe.each(cases)('one date of a %s series', (_name, ics) => {
  const second = expandForRange(ics)[1]

  it('is deleted alone', () => {
    const out = removeOccurrence(ics, 'u', second.recurrenceId!)!
    expect(titles(out)).toEqual(['20300101 Daily', '20300103 Daily', '20300104 Daily'])
  })

  it('is changed alone and can then be deleted', () => {
    const own = addOverride(ics, 'u', second.recurrenceId!)!
    expect(hasOverride(own, 'u', second.recurrenceId!)).toBe(true)
    expect(titles(own).sort()).toEqual(['20300101 Daily', '20300102 Daily', '20300103 Daily', '20300104 Daily'])
    const patched = patchEventICS(own, 'u', { summary: 'Once', location: '', description: '', allDay: second.allDay, occurrenceStart: second.start, start: second.start, end: second.end, recurrenceId: second.recurrenceId })!
    expect(titles(patched).sort()).toEqual(['20300101 Daily', '20300102 Once', '20300103 Daily', '20300104 Daily'])
    expect(titles(removeOccurrence(patched, 'u', second.recurrenceId!)!)).toEqual(['20300101 Daily', '20300103 Daily', '20300104 Daily'])
  })
})

describe('a date in the hour that summer time skips', () => {
  it('is excluded with the time of the series', () => {
    const ics = series('DTSTART;TZID=Europe/Berlin:20300330T023000', 'DTEND;TZID=Europe/Berlin:20300330T033000')
    const gap = expandForRange(ics)[1]
    const out = removeOccurrence(ics, 'u', gap.recurrenceId!)!
    expect(out).toContain('EXDATE;TZID=Europe/Berlin:20300331T023000')
    expect(titles(out)).toHaveLength(3)
  })
})
