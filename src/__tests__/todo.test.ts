import { describe, it, expect } from 'vitest'
import { newTodoIcs, patchTodo, advanceTodo, reminderOfTask } from '../lib/todo'
import { taskTree, dueFields, dueValue, overdue, repeatFields, repeatRule } from '../lib/taskList'
import { taskReminders } from '../lib/loadReminders'
import { dueAt, mergeSources } from '../lib/reminders'
import type { ApiTask } from '../api'

const elsewhere = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//other//EN', 'BEGIN:VTODO', 'UID:t1', 'SUMMARY:Old', 'DUE;TZID=Europe/Berlin:20300506T090000', 'PRIORITY:1', 'CATEGORIES:home', 'X-APPLE-SORT-ORDER:7', 'SEQUENCE:2',
  'BEGIN:VALARM', 'ACTION:EMAIL', 'TRIGGER:-P1D', 'END:VALARM', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')

const lines = (ics: string | null) => (ics ?? '').split('\r\n')

describe('editing a task', () => {
  it('changes only what was changed and keeps unknown properties and foreign alarms', () => {
    const out = lines(patchTodo(elsewhere, { summary: 'New, title' }))
    expect(out).toContain('SUMMARY:New\\, title')
    for (const kept of ['PRIORITY:1', 'CATEGORIES:home', 'X-APPLE-SORT-ORDER:7', 'ACTION:EMAIL', 'DUE;TZID=Europe/Berlin:20300506T090000', 'PRODID:-//other//EN']) expect(out).toContain(kept)
    expect(out).toContain('SEQUENCE:3')
    expect(out.filter((l) => l.startsWith('SUMMARY:'))).toHaveLength(1)
  })

  it('writes a changed due time in the zone it had, and a date as a date', () => {
    expect(lines(patchTodo(elsewhere, { due: '20300507T080000Z' }))).toContain('DUE;TZID=Europe/Berlin:20300507T100000')
    expect(lines(patchTodo(elsewhere, { due: '20300507' }))).toContain('DUE;VALUE=DATE:20300507')
  })

  it('removes the repeat with the due date', () => {
    const repeating = patchTodo(elsewhere, { rrule: 'FREQ=DAILY' })!
    const out = lines(patchTodo(repeating, { due: '' }))
    expect(out.some((l) => l.startsWith('DUE') || l.startsWith('RRULE'))).toBe(false)
  })

  it('marks done and open again', () => {
    const done = patchTodo(elsewhere, { done: true })!
    expect(lines(done)).toContain('STATUS:COMPLETED')
    expect(lines(done)).toContain('PERCENT-COMPLETE:100')
    expect(done).toMatch(/\r\nCOMPLETED:\d{8}T\d{6}Z\r\n/)
    const open = patchTodo(done, { done: false })!
    expect(lines(open)).toContain('STATUS:NEEDS-ACTION')
    expect(open).not.toContain('COMPLETED:')
    expect(open).not.toContain('PERCENT-COMPLETE')
  })

  it('sets a reminder before the due time and replaces only shown alarms', () => {
    const set = patchTodo(elsewhere, { reminder: -900 })!
    expect(lines(set)).toContain('TRIGGER;RELATED=END:-PT15M')
    expect(lines(set)).toContain('ACTION:EMAIL')
    const cleared = patchTodo(set, { reminder: '' })!
    expect(cleared).not.toContain('RELATED=END')
    expect(cleared).toContain('ACTION:EMAIL')
  })

  it('creates a task and a step', () => {
    const out = lines(newTodoIcs({ uid: 'u2', summary: 'Step; one', parent: 't1' }))
    expect(out).toContain('BEGIN:VTODO')
    expect(out).toContain('SUMMARY:Step\\; one')
    expect(out).toContain('RELATED-TO;RELTYPE=PARENT:t1')
  })

  it('moves a repeating task to the next date, counting down', () => {
    const ics = ['BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:r', 'DTSTART;VALUE=DATE:20300504', 'DUE;VALUE=DATE:20300506', 'RRULE:FREQ=WEEKLY;COUNT=3', 'STATUS:IN-PROCESS', 'END:VTODO', 'END:VCALENDAR'].join('\r\n')
    const out = lines(advanceTodo(ics, { due: '20300506', start: '20300504' }, '20300513'))
    expect(out).toContain('DUE;VALUE=DATE:20300513')
    expect(out).toContain('DTSTART;VALUE=DATE:20300511')
    expect(out).toContain('RRULE:FREQ=WEEKLY;COUNT=2')
    expect(out).toContain('STATUS:NEEDS-ACTION')
  })
})

const task = (uid: string, extra: Partial<ApiTask> = {}): ApiTask => ({ uid, href: `/c/${uid}.ics`, etag: '1', ics: '', summary: uid, notes: '', due: '', start: '', done: false, completed: '', created: '', parent: '', rrule: '', alarms: [], ...extra })

describe('the task list', () => {
  it('puts steps under their task, sorts by due date and hides nothing', () => {
    const tree = taskTree([task('b'), task('a', { due: '20300101' }), task('s', { parent: 'a' }), task('deep', { parent: 's' }), task('orphan', { parent: 'gone' }), task('c', { done: true }), task('left', { parent: 'c' }), task('x', { parent: 'y' }), task('y', { parent: 'x' })])
    expect(tree.open.map((n) => [n.task.uid, n.steps.map((s) => s.uid)])).toEqual([['a', ['s']], ['b', []], ['deep', []], ['left', []], ['orphan', []], ['x', []], ['y', []]])
    expect(tree.done.map((n) => n.task.uid)).toEqual(['c'])
  })

  it('converts due dates, repeats and overdue', () => {
    expect(dueFields('20300506')).toEqual({ date: '2030-05-06', time: '' })
    expect(dueValue('2030-05-06', '')).toBe('20300506')
    expect(dueFields(dueValue('2030-05-06', '09:30'))).toEqual({ date: '2030-05-06', time: '09:30' })
    expect(overdue('20300506', new Date(2030, 4, 6, 23).getTime())).toBe(false)
    expect(overdue('20300506', new Date(2030, 4, 7, 0, 1).getTime())).toBe(true)
    expect(repeatFields('FREQ=WEEKLY;INTERVAL=2')).toEqual({ freq: 'WEEKLY', interval: 2 })
    expect(repeatFields('FREQ=WEEKLY;BYDAY=MO')).toEqual({ freq: 'custom', interval: 1 })
    expect(repeatRule('DAILY', 1)).toBe('FREQ=DAILY')
    expect(repeatRule('MONTHLY', 3)).toBe('FREQ=MONTHLY;INTERVAL=3')
  })

  it('keeps an alarm it cannot show', () => {
    expect(reminderOfTask(task('a', { alarms: [{ offset: -900, fromEnd: true }] }))).toBe(-900)
    expect(reminderOfTask(task('a', { start: '20300101', alarms: [{ offset: -900 }] }))).toBe('keep')
    expect(reminderOfTask(task('a', { alarms: [{ at: '20300101T000000Z' }] }))).toBe('keep')
  })
})

describe('task reminders', () => {
  const due = '20300506T100000Z'
  const source = (extra: Partial<ApiTask>) => ({ email: 'erika@example.test', calendar: 'tasks:/c/', events: taskReminders([task('t', { due, alarms: [{ offset: -900, fromEnd: true }], ...extra })], 'tasks:/c/') })

  it('fire before the due time, also when the app is opened hours late, never for done tasks', () => {
    expect(dueAt([source({})], Date.UTC(2030, 4, 6, 9, 44))).toHaveLength(0)
    expect(dueAt([source({})], Date.UTC(2030, 4, 6, 9, 45))).toHaveLength(1)
    expect(dueAt([source({})], Date.UTC(2030, 4, 6, 20))).toHaveLength(1)
    expect(dueAt([source({ done: true })], Date.UTC(2030, 4, 6, 9, 50))).toHaveLength(0)
  })

  it('are kept when the task lists of an account cannot be read', () => {
    const before = [source({}), { email: 'erika@example.test', calendar: '/cal/', events: [] }]
    const merged = mergeSources(before, [{ email: 'erika@example.test', calendar: 'tasks:', events: null }])
    expect(merged.map((s) => s.calendar)).toEqual(['tasks:/c/'])
  })
})
