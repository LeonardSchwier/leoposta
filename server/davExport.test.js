import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeCalendars } from './lib/ics.js'

const tz = 'BEGIN:VTIMEZONE\r\nTZID:Europe/Berlin\r\nEND:VTIMEZONE'
const wrap = (...parts) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//EN', ...parts, 'END:VCALENDAR', ''].join('\r\n')
const event = (uid, extra = '') => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID=Europe/Berlin:20260901T100000\r\n${extra}SUMMARY:${uid}\r\nEND:VEVENT`
const count = (text, mark) => text.split(mark).length - 1

test('one calendar holds every entry and each time zone once', () => {
  const out = mergeCalendars([
    wrap(tz, event('a', 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\n')),
    wrap(tz, event('b')),
    wrap('BEGIN:VTODO\r\nUID:t\r\nEND:VTODO'),
    wrap('BEGIN:VJOURNAL\r\nUID:j\r\nEND:VJOURNAL')
  ])
  assert.equal(count(out, 'BEGIN:VCALENDAR'), 1)
  assert.equal(count(out, 'BEGIN:VTIMEZONE'), 1)
  assert.equal(count(out, 'BEGIN:VEVENT'), 2)
  assert.equal(count(out, 'BEGIN:VALARM'), 1)
  assert.equal(count(out, 'BEGIN:VTODO'), 1)
  assert.equal(count(out, 'BEGIN:VJOURNAL'), 1)
  assert.ok(out.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n') && out.endsWith('END:VCALENDAR\r\n'))
})

test('an empty calendar is still a calendar, and lines are not rewritten', () => {
  assert.match(mergeCalendars([]), /^BEGIN:VCALENDAR\r\n[\s\S]*END:VCALENDAR\r\n$/)
  const folded = event('long', 'DESCRIPTION:first part\r\n  second part\r\n')
  assert.ok(mergeCalendars([wrap(folded)]).includes('DESCRIPTION:first part\r\n  second part'))
})
