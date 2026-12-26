import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTodo, readTasks, MAX_TASK_ICS } from './todos.js'
import { extractComponents, listCalendars, listTaskLists } from './davCollections.js'

const todo = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:t1', ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')

test('reads title, notes, due date, state, parent step and alarms', () => {
  const t = parseTodo(todo('SUMMARY:Buy milk\\, bread', 'DESCRIPTION:two\\nlines', 'DUE;VALUE=DATE:20300506', 'RELATED-TO;RELTYPE=PARENT:p1', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;RELATED=END:PT9H', 'END:VALARM'))
  assert.equal(t.summary, 'Buy milk, bread')
  assert.equal(t.notes, 'two\nlines')
  assert.equal(t.due, '20300506')
  assert.equal(t.done, false)
  assert.equal(t.parent, 'p1')
  assert.deepEqual(t.alarms, [{ offset: 32400, fromEnd: true }])
  assert.equal(t.next, undefined)
})

test('a relation that is not a parent is not a step, and completed or cancelled tasks are done', () => {
  assert.equal(parseTodo(todo('RELATED-TO;RELTYPE=SIBLING:x')).parent, '')
  assert.equal(parseTodo(todo('RELATED-TO:x')).parent, 'x')
  assert.equal(parseTodo(todo('STATUS:COMPLETED')).done, true)
  assert.equal(parseTodo(todo('STATUS:CANCELLED')).done, true)
  assert.equal(parseTodo(todo('COMPLETED:20300101T000000Z')).done, true)
  assert.equal(parseTodo(todo('STATUS:IN-PROCESS')).done, false)
})

test('the next due date of a repeating task follows the rule, its end and the month length', () => {
  const next = (...lines) => parseTodo(todo(...lines)).next
  assert.equal(next('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY;INTERVAL=3'), '20300509')
  assert.equal(next('DUE;VALUE=DATE:20300131', 'RRULE:FREQ=MONTHLY'), '20300331')
  assert.equal(next('DUE:20300506T080000Z', 'RRULE:FREQ=WEEKLY'), '20300513T080000Z')
  assert.equal(next('DUE;TZID=Europe/Berlin:20300330T090000', 'RRULE:FREQ=DAILY'), '20300331T070000Z')
  assert.equal(next('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY;COUNT=1'), null)
  assert.equal(next('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY;UNTIL=20300506'), null)
  assert.equal(next('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=HOURLY'), undefined)
  assert.equal(next('RRULE:FREQ=DAILY'), undefined)
})

test('an object without a VTODO is left out and an oversized one is counted', () => {
  const big = todo(`DESCRIPTION:${'x'.repeat(MAX_TASK_ICS)}`)
  const out = readTasks([{ href: '/c/a.ics', etag: '1', ics: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n' }, { href: '/c/b.ics', etag: '2', ics: big }, { href: '/c/c%40d.ics', etag: '3', ics: 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nSUMMARY:No uid\r\nEND:VTODO\r\nEND:VCALENDAR' }])
  assert.equal(out.skipped, 1)
  assert.deepEqual(out.tasks.map((t) => [t.uid, t.summary, t.etag]), [['c@d', 'No uid', '3']])
})

const collection = (href, comps) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop><d:displayname>${href}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>${comps.length ? `<c:supported-calendar-component-set>${comps.map((n) => `<c:comp name="${n}"/>`).join('')}</c:supported-calendar-component-set>` : ''}</d:prop></d:propstat></d:response>`

test('task lists are the collections that hold VTODO; calendars leave out the task-only ones', async () => {
  const xml = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${collection('/h/events/', ['VEVENT'])}${collection('/h/tasks/', ['VTODO'])}${collection('/h/both/', ['VEVENT', 'VTODO'])}${collection('/h/unsaid/', [])}</d:multistatus>`
  const dav = { resolveBase: async () => ({ basePath: '/h/' }), request: async () => ({ body: xml }) }
  assert.deepEqual([...extractComponents(xml).keys()], ['/h/events/', '/h/tasks/', '/h/both/'])
  assert.deepEqual((await listTaskLists({}, dav)).map((l) => l.href), ['/h/tasks/', '/h/both/'])
  assert.deepEqual((await listCalendars({}, dav)).map((l) => l.href), ['/h/events/', '/h/both/', '/h/unsaid/'])
})
