import { describe, expect, it } from 'vitest'
import contract from '../../docs/contracts/task-details.json'
import { escText, unfold } from '../lib/icsPatch'
import { advanceTodo, nextDue, patchTodo } from '../lib/todo'

const date = (key: string, value: string) => key + (value.length === 8 ? ';VALUE=DATE:' : ':') + value

describe('Linux task details contract', () => {
  it('uses the first contract version', () => {
    expect(contract.version).toBe(1)
  })

  it.each(contract.cases)('stores completion for $label', task => {
    const { uid, summary, notes, start, due, rule, extra, next, nextDue: expectedDue, remaining } = task
    const text = [`SUMMARY:${escText(summary)}`]
    if (notes) text.push(`DESCRIPTION:${escText(notes)}`)
    const input = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//contract//EN', 'BEGIN:VTODO', `UID:${uid}`, ...text,
      date('DTSTART', start), date('DUE', due), `RRULE:${rule}`, 'STATUS:NEEDS-ACTION',
      'SEQUENCE:7', 'DTSTAMP:20260101T000000Z', ...extra, 'END:VTODO', 'END:VCALENDAR', '',
    ].join('\r\n')
    const result = next === null ? patchTodo(input, { done: true }) : advanceTodo(input, task, next, remaining)
    expect(result).not.toBeNull()
    const lines = unfold(result!)
    const properties = (key: string) => lines.filter(line => line.startsWith(key + ':') || line.startsWith(key + ';'))
    expect(properties('UID')).toEqual([`UID:${uid}`])
    expect(properties('SEQUENCE')).toEqual(['SEQUENCE:8'])
    expect(properties('DTSTAMP')).toEqual([expect.stringMatching(/^DTSTAMP:\d{8}T\d{6}Z$/)])
    expect(properties('LAST-MODIFIED')).toEqual([expect.stringMatching(/^LAST-MODIFIED:\d{8}T\d{6}Z$/)])
    expect(properties('SUMMARY')).toEqual([`SUMMARY:${summary}`])
    if (notes) expect(lines).toContain('DESCRIPTION:' + notes.replaceAll(',', '\\,'))
    const preserved = extra.map(line => line === 'TRIGGER;VALUE=DATE-TIME:20260131T180000Z'
      ? 'TRIGGER;VALUE=DATE-TIME:20260331T180000Z' : line)
    for (const line of preserved) expect(lines).toContain(line)
    expect(properties('TRIGGER')).toEqual(preserved.filter(line => line.startsWith('TRIGGER;')))
    expect(properties('DTSTART')).toEqual([date('DTSTART', next ?? start)])
    expect(properties('DUE')).toEqual([date('DUE', expectedDue ?? due)])
    if (next === null) {
      expect(remaining).toBe(0)
      expect(properties('RRULE')).toEqual([`RRULE:${rule}`])
      expect(properties('STATUS')).toEqual(['STATUS:COMPLETED'])
      expect(properties('COMPLETED')).toEqual([expect.stringMatching(/^COMPLETED:\d{8}T\d{6}Z$/)])
      expect(properties('PERCENT-COMPLETE')).toEqual(['PERCENT-COMPLETE:100'])
    } else {
      expect(nextDue(task, next)).toBe(expectedDue)
      expect(properties('RRULE')).toEqual([`RRULE:${rule.replace(/COUNT=\d+/, 'COUNT=' + remaining)}`])
      expect(properties('STATUS')).toEqual(['STATUS:NEEDS-ACTION'])
      expect(properties('COMPLETED')).toEqual([])
      expect(properties('PERCENT-COMPLETE')).toEqual([])
    }
  })
})
