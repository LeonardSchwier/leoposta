import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { parseTodo, readTasks, MAX_TASK_ICS, taskListBody } from './todos.js'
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
  assert.equal(next('RRULE:FREQ=DAILY'), null)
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

const due = (...lines) => parseTodo(todo('DUE;VALUE=DATE:20300506', ...lines))

test('a rule with a part that is not calculated is refused', () => {
  for (const rule of ['DAILY;BYDAY=MO', 'DAILY;BYMONTH=1', 'DAILY;BYMONTHDAY=1', 'YEARLY;BYYEARDAY=1', 'YEARLY;BYWEEKNO=2', 'DAILY;BYHOUR=9', 'WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU', 'MONTHLY;BYMONTHDAY=40', 'MONTHLY;BYDAY=XX', 'DAILY;COUNT=x', 'DAILY;UNTIL=soon', 'DAILY;INTERVAL=0']) {
    assert.equal(due(`RRULE:FREQ=${rule}`).next, undefined, rule)
  }
  assert.equal(due('RRULE:FREQ=DAILY', 'RDATE;VALUE=DATE:20300601').next, undefined)
  assert.equal(due('RRULE:FREQ=WEEKLY;BYDAY=MO;WKST=MO').next, '20300513')
})

test('the series starts at DTSTART when there is one', () => {
  assert.equal(parseTodo(todo('DTSTART;VALUE=DATE:20300504', 'DUE;VALUE=DATE:20300506', 'RRULE:FREQ=MONTHLY')).next, '20300604')
})

test('only a real end of the rule finishes a series', () => {
  assert.equal(due('RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30').next, undefined)
  const excluded = Array.from({ length: 400 }, (_, i) => new Date(Date.UTC(2030, 4, 7 + i)).toISOString().slice(0, 10).replaceAll('-', ''))
  assert.equal(due('RRULE:FREQ=DAILY', `EXDATE;VALUE=DATE:${excluded.join(',')}`).next, undefined)
  let now = 0
  mock.method(Date, 'now', () => (now += 1000))
  assert.equal(due('RRULE:FREQ=DAILY;COUNT=5', `EXDATE;VALUE=DATE:${excluded.slice(0, 3).join(',')}`).next, undefined)
  mock.restoreAll()
  assert.equal(due('RRULE:FREQ=DAILY;COUNT=1').next, null)
})

test('the remaining count includes the dates that are skipped', () => {
  const t = due('RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;VALUE=DATE:20300507')
  assert.deepEqual([t.next, t.nextCount], ['20300508', 3])
})

const override = (id, ...lines) => ['BEGIN:VTODO', 'UID:t1', `RECURRENCE-ID;VALUE=DATE:${id}`, ...lines, 'END:VTODO']
const withOverride = (id, ...lines) => todo('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY').replace('END:VCALENDAR', [...override(id, ...lines), 'END:VCALENDAR'].join('\r\n'))

test('a date already completed or cancelled elsewhere is skipped, a changed one is not guessed', () => {
  assert.equal(parseTodo(withOverride('20300507', 'STATUS:COMPLETED')).next, '20300508')
  assert.equal(parseTodo(withOverride('20300507', 'STATUS:CANCELLED')).next, '20300508')
  assert.equal(parseTodo(withOverride('20300507', 'SUMMARY:Other')).next, undefined)
  assert.equal(parseTodo(withOverride('20300506', 'SUMMARY:Other')).next, '20300507')
})

test('reading a list has a total time budget', () => {
  const objects = Array.from({ length: 20 }, (_, i) => ({ href: `/c/${i}.ics`, etag: '1', ics: todo('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY') }))
  let now = 0
  const out = readTasks(objects, () => (now += 500))
  assert.ok(out.skipped > 0)
  assert.equal(out.tasks.length + out.skipped, 20)
})

test('a UID taken from the file name cannot add lines', () => {
  const out = readTasks([{ href: '/c/a%0D%0AX-EVIL%3A1%3Bb.ics', etag: '1', ics: 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nSUMMARY:x\r\nEND:VTODO\r\nEND:VCALENDAR' }])
  assert.equal(out.tasks[0].uid, 'aX-EVIL:1\\;b')
})

test('a new task list keeps markup in its name as text', () => {
  const body = taskListBody('A </d:displayname> & <b>')
  assert.ok(body.includes('<d:displayname>A &lt;/d:displayname&gt; &amp; &lt;b&gt;</d:displayname>'))
})

test('duration gives a deadline in the start time basis', () => {
  assert.equal(parseTodo(todo('DTSTART:20300506T090000Z', 'DURATION:PT2H')).due, '20300506T110000Z')
  assert.equal(parseTodo(todo('DTSTART:20300506T230000', 'DURATION:PT90M')).due, '20300507T003000')
  assert.equal(parseTodo(todo('DTSTART;TZID=Europe/Berlin:20300506T090000', 'DURATION:PT2H')).due, '20300506T090000Z')
  assert.equal(parseTodo(todo('DTSTART;VALUE=DATE:20300506', 'DURATION:P1W')).due, '20300513')
  assert.equal(parseTodo(todo('DTSTART:20300506T090000Z', 'DURATION:-PT1H')).due, '')
  assert.equal(parseTodo(todo('DURATION:PT2H')).due, '')
})

test('day and week durations retain the local hour across daylight saving', () => {
  const due = (duration) => parseTodo(todo('DTSTART;TZID=Europe/Berlin:20270327T090000', 'DURATION:' + duration)).due
  assert.equal(due('P1D'), '20270328T070000Z')
  assert.equal(due('PT24H'), '20270328T080000Z')
  assert.equal(due('P1DT2H'), '20270328T090000Z')
  assert.equal(due('P1W'), '20270403T070000Z')
})
