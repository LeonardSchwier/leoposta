import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { escapeText } from './ics.js'
import { parseTodo } from './todos.js'

const contract = JSON.parse(readFileSync(new URL('../../docs/contracts/task-details.json', import.meta.url), 'utf8'))
const date = (key, value) => key + (value.length === 8 ? ';VALUE=DATE:' : ':') + value

for (const task of contract.cases) {
  test('Linux parses task details and remaining occurrences: ' + task.label, () => {
    const { uid, summary, notes, start, due, rule, extra, next, remaining } = task
    const text = [`SUMMARY:${escapeText(summary)}`]
    if (notes) text.push(`DESCRIPTION:${escapeText(notes)}`)
    const input = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//contract//EN', 'BEGIN:VTODO', `UID:${uid}`, ...text,
      date('DTSTART', start), date('DUE', due), `RRULE:${rule}`, 'STATUS:NEEDS-ACTION',
      'SEQUENCE:7', 'DTSTAMP:20260101T000000Z', ...extra, 'END:VTODO', 'END:VCALENDAR', '',
    ].join('\r\n')
    const parsed = parseTodo(input)
    assert.equal(parsed.uid, uid)
    assert.equal(parsed.summary, summary)
    assert.equal(parsed.notes, notes ?? '')
    assert.equal(parsed.start, start)
    assert.equal(parsed.due, due)
    assert.equal(parsed.done, false)
    assert.equal(parsed.completed, '')
    assert.equal(parsed.rrule, rule)
    assert.equal(parsed.next, next)
    if (next === null) {
      assert.equal(remaining, 0)
      assert.equal(parsed.nextCount, undefined)
    } else {
      assert.equal(parsed.nextCount, remaining)
    }
    const alarms = {
      'plant-care': [{ offset: -900, fromEnd: true }],
      'month-end': [{ at: '20260131T180000Z' }],
    }
    assert.deepEqual(parsed.alarms, alarms[uid] ?? [])
  })
}
