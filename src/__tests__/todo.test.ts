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

  const repeating = (...body: string[]) => ['BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:r', ...body, 'END:VTODO', 'END:VCALENDAR'].join('\r\n')
  const override = (id: string, status: string) => ['BEGIN:VTODO', 'UID:r', `RECURRENCE-ID;VALUE=DATE:${id}`, `STATUS:${status}`, `SUMMARY:on ${id}`, 'END:VTODO']

  it('moves a repeating task from its start, keeping the distance to the due date', () => {
    const ics = repeating('DTSTART;VALUE=DATE:20300504', 'DUE;VALUE=DATE:20300506', 'RRULE:FREQ=MONTHLY;COUNT=5', 'STATUS:IN-PROCESS')
    const out = lines(advanceTodo(ics, { due: '20300506', start: '20300504' }, '20300604', 4))
    expect(out).toContain('DTSTART;VALUE=DATE:20300604')
    expect(out).toContain('DUE;VALUE=DATE:20300606')
    expect(out).toContain('RRULE:FREQ=MONTHLY;COUNT=4')
    expect(out).toContain('STATUS:NEEDS-ACTION')
  })

  it('moves absolute reminders along', () => {
    const ics = repeating('DUE:20300506T100000Z', 'RRULE:FREQ=DAILY', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER;VALUE=DATE-TIME:20300506T090000Z', 'END:VALARM')
    expect(lines(advanceTodo(ics, { due: '20300506T100000Z', start: '' }, '20300507T100000Z'))).toContain('TRIGGER;VALUE=DATE-TIME:20300507T090000Z')
  })

  it('drops the changed dates that the series has passed and keeps the later ones', () => {
    const ics = repeating('DUE;VALUE=DATE:20300506', 'RRULE:FREQ=DAILY').replace('END:VCALENDAR', [...override('20300506', 'NEEDS-ACTION'), ...override('20300509', 'COMPLETED'), 'END:VCALENDAR'].join('\r\n'))
    const out = advanceTodo(ics, { due: '20300506', start: '' }, '20300507')!
    expect(out).not.toContain('on 20300506')
    expect(out).toContain('on 20300509')
    expect(patchTodo(ics, { done: true })).not.toContain('on 20300506')
  })

  it('gives a repeating task a start, and moves it with the due date', () => {
    const plain = repeating('DUE;VALUE=DATE:20300506')
    const set = patchTodo(plain, { rrule: 'FREQ=WEEKLY' })!
    expect(lines(set)).toContain('DTSTART;VALUE=DATE:20300506')
    const moved = lines(patchTodo(repeating('DTSTART;VALUE=DATE:20300504', 'DUE;VALUE=DATE:20300506', 'RRULE:FREQ=WEEKLY'), { due: '20300509' }))
    expect(moved).toContain('DTSTART;VALUE=DATE:20300507')
    expect(lines(patchTodo(plain, { summary: 'x' })).some((l) => l.startsWith('DTSTART'))).toBe(false)
  })

  it('compares a zoned start in its own zone', () => {
    const ics = repeating('DTSTART;TZID=Pacific/Auckland:20300506T200000', 'DUE:20300506T120000Z')
    expect(lines(patchTodo(ics, { due: '20300506T090000Z' }))).toContain('DTSTART;TZID=Pacific/Auckland:20300506T200000')
  })

  it('keeps a time zone it does not know', () => {
    const ics = repeating('DUE;TZID=Custom/Zone:20300506T090000', 'RRULE:FREQ=DAILY')
    expect(lines(patchTodo(ics, { due: dueValue('2030-05-07', '09:00') }))).toContain('DUE;TZID=Custom/Zone:20300507T090000')
    expect(lines(advanceTodo(ics, { due: '20300506T090000', start: '' }, '20300507T090000'))).toContain('DUE;TZID=Custom/Zone:20300507T090000')
  })

  it('cannot be made to add lines through the parent', () => {
    expect(lines(newTodoIcs({ uid: 'u', summary: 's', parent: 'a\r\nX-EVIL:1' })).some((l) => l.startsWith('X-EVIL'))).toBe(false)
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

it('clears additional dates and exclusion rules only on explicit repeat replacement', () => {
  const task = elsewhere.replace('PRIORITY:1', [
    'RRULE:FREQ=DAILY', 'RDATE:20300510T090000Z', 'RDATE:20300511T090000Z', 'EXRULE:FREQ=YEARLY', 'PRIORITY:1'
  ].join('\r\n'))
  expect(patchTodo(task, { summary: 'Call' })).toContain('RDATE:')
  for (const rrule of ['FREQ=WEEKLY', '']) {
    const changed = patchTodo(task, { rrule })
    expect(changed).not.toMatch(/^(RDATE|EXRULE):/m)
    expect(changed).toContain('PRIORITY:1')
  }
})

it('retains the duration without inserting a second deadline on completion', () => {
  const task = elsewhere.replace('DUE;TZID=Europe/Berlin:20300506T090000', 'DTSTART:20300506T090000Z\r\nDURATION:PT2H\r\nRRULE:FREQ=DAILY')
  const changed = advanceTodo(task, { start: '20300506T090000Z', due: '20300506T110000Z' }, '20300507T090000Z')
  expect(changed).toContain('DURATION:PT2H')
  expect(changed).not.toContain('DUE:')
})
