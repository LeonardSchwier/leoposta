import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeCalendars } from './lib/ics.js'
import { missingEntries } from './lib/davExport.js'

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

const zone = (id, offset) => `BEGIN:VTIMEZONE\r\nTZID:${id}\r\nBEGIN:STANDARD\r\nTZOFFSETTO:${offset}\r\nEND:STANDARD\r\nEND:VTIMEZONE`
const at = (uid, id) => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART;TZID=${id}:20260901T100000\r\nEND:VEVENT`

test('two different zones under one made-up name both survive', () => {
  const name = 'Customized Time Zone'
  const out = mergeCalendars([wrap(zone(name, '+0100'), at('a', `"${name}"`)), wrap(zone(name, '+0500'), at('b', `"${name}"`)), wrap(zone(name, '+0100'), at('c', `"${name}"`))])
  assert.equal(count(out, 'BEGIN:VTIMEZONE'), 2)
  assert.match(out, /TZID:Customized Time Zone-2\r\nBEGIN:STANDARD\r\nTZOFFSETTO:\+0500/)
  assert.match(out, /UID:b\r\nDTSTART;TZID="Customized Time Zone-2":/)
  assert.match(out, /UID:c\r\nDTSTART;TZID="Customized Time Zone":/)
})

test('a zone known by its public name keeps the name, whatever the file says about it', () => {
  const out = mergeCalendars([wrap(zone('Europe/Berlin', '+0100'), at('a', 'Europe/Berlin')), wrap(zone('Europe/Berlin', '+0200'), at('b', 'Europe/Berlin'))])
  assert.equal(count(out, 'BEGIN:VTIMEZONE'), 1)
  assert.doesNotMatch(out, /Europe\/Berlin-2/)
})

test('entries the server listed but did not send are found', () => {
  const listed = ['/dav/a%20b.ics', '/dav/c.ics', '/dav/d.ics']
  assert.deepEqual(missingEntries(listed, [{ href: '/dav/a b.ics' }, { href: 'https://dav.example.test/dav/c.ics' }]), ['/dav/d.ics'])
})

test('zone names with a colon, a comma or a semicolon are renamed where they are used too', () => {
  for (const [property, parameter] of [['(UTC+01:00) Amsterdam', '(UTC+01:00) Amsterdam'], ['A\\, B\\; C', 'A, B; C']]) {
    const out = mergeCalendars([wrap(zone(property, '+0100'), at('a', `"${parameter}"`)), wrap(zone(property, '+0500'), at('b', `"${parameter}"`))])
    assert.ok(out.includes(`UID:b\r\nDTSTART;TZID="${parameter}-2":`), out)
    assert.ok(out.includes(`UID:a\r\nDTSTART;TZID="${parameter}":`), out)
  }
})

test('a large collection is compared in one pass', () => {
  const listed = Array.from({ length: 50_000 }, (_, i) => `/dav/entry-${i}.ics`)
  const started = performance.now()
  assert.deepEqual(missingEntries(listed, listed.map((href) => ({ href }))), [])
  assert.ok(performance.now() - started < 3000)
})

test('only actual zone parameters change, including mixed case and folded lines', () => {
  const extra = ['URL:https://example.test/;TZID=Local', 'DESCRIPTION:Keep ;TZID=Local',
    'ATTENDEE;CN="Room;TZId=Local":mailto:guest@example.test']
  const second = at('two', 'Local').replace('DTSTART;TZID=Local', 'DTSTART;X-NAME="At: 09;30";tz\r\n id="Local"')
    .replace('END:VEVENT', [...extra, 'END:VEVENT'].join('\r\n'))
  const merged = mergeCalendars([wrap(zone('Local', '+0100'), at('one', 'Local')), wrap(zone('Local', '+0200'), second)])
  assert.ok(merged.includes('DTSTART;X-NAME="At: 09;30";tzid="Local-2":'))
  for (const line of extra) assert.ok(merged.includes(line + '\r\n'))
})

test('custom zone variants reuse their assigned name even when a suffix is occupied', () => {
  const calendars = [wrap(zone('Lab-2', '+0100'), at('first', 'Lab-2'))]
  for (const offset of ['+0200', '+0300', '+0400', '+0300']) {
    calendars.push(wrap(zone('Lab', offset), at(offset, 'Lab')))
  }
  const merged = mergeCalendars(calendars)
  assert.equal(count(merged, 'BEGIN:VTIMEZONE'), 4)
  assert.equal(count(merged, 'DTSTART;TZID=Lab-3:'), 2)
  assert.equal(count(merged, 'DTSTART;TZID=Lab-4:'), 1)
})
