import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { Dav } from './dav'
import contract from '../../docs/contracts/task-details.json' with { type: 'json' }

test.use({ timezoneId: 'UTC' })

const unfold = (t: string) => t.replace(/\r?\n[ \t]/g, '')
const stored = async (dav: Dav, list: string) => Object.values(await dav.list(list)).map(unfold)
const find = async (dav: Dav, list: string, summary: string) => (await stored(dav, list)).find((t) => t.includes(`SUMMARY:${summary}\r\n`)) ?? ''
const todo = (uid: string, lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN', 'BEGIN:VTODO', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n')
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const compact = (iso: string) => iso.replace(/-/g, '')

async function openTasks(app: Page) {
  await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
  await expect(app.getByRole('heading', { name: 'Task Lists' })).toBeVisible()
}

const editor = (app: Page) => app.getByRole('dialog', { name: 'Task' })

test('a list, a repeating task with a step and a reminder are stored as VTODO and completing moves to the next date', async ({ app, user }) => {
  const dav = new Dav(user)
  await dav.init()
  await openTasks(app)
  await app.getByLabel('New list name').fill('Household')
  await app.getByRole('button', { name: 'Create list' }).click()
  await expect(app.getByRole('navigation', { name: 'Task lists' }).getByRole('button', { name: 'Household' })).toBeVisible()
  const [list] = await dav.collections()

  await app.getByLabel('New task').fill('Water plants')
  await app.getByRole('button', { name: 'Add', exact: true }).click()
  await app.getByRole('button', { name: /^Water plants/ }).click()
  await editor(app).getByLabel('Due date').fill(day(1))
  await editor(app).getByRole('combobox', { name: 'Repeat', exact: true }).selectOption({ label: 'Weekly' })
  await editor(app).getByRole('combobox', { name: 'Reminder' }).selectOption({ label: 'On the day at 09:00' })
  await editor(app).getByLabel('Notes').fill('Balcony first')
  await editor(app).getByRole('button', { name: 'Save' }).click()
  await expect(editor(app)).toHaveCount(0)
  await expect.poll(() => find(dav, list, 'Water plants')).toContain(`DUE;VALUE=DATE:${compact(day(1))}`)
  const saved = await find(dav, list, 'Water plants')
  expect(saved).toContain('RRULE:FREQ=WEEKLY')
  expect(saved).toContain(`DTSTART;VALUE=DATE:${compact(day(1))}`)
  expect(saved).toContain('TRIGGER;RELATED=END:PT9H')
  expect(saved).toContain('DESCRIPTION:Balcony first')

  await app.getByRole('button', { name: /^Water plants/ }).click()
  await editor(app).getByLabel('New step').fill('Fill the can')
  await editor(app).getByRole('button', { name: 'Add step' }).click()
  await editor(app).getByRole('checkbox', { name: 'Step done: Fill the can' }).click()
  await expect(editor(app).getByRole('checkbox', { name: 'Step done: Fill the can' })).toBeChecked()
  const uid = /UID:(.+)\r/.exec(saved)![1]
  await expect.poll(() => find(dav, list, 'Fill the can')).toContain(`RELATED-TO;RELTYPE=PARENT:${uid}`)
  expect(await find(dav, list, 'Fill the can')).toContain('STATUS:COMPLETED')
  await editor(app).getByRole('button', { name: 'Cancel' }).click()

  await app.getByRole('checkbox', { name: 'Done: Water plants' }).click()
  await expect.poll(() => find(dav, list, 'Water plants')).toContain(`DUE;VALUE=DATE:${compact(day(8))}`)
  expect(await find(dav, list, 'Water plants')).toContain('STATUS:NEEDS-ACTION')
  await expect.poll(() => find(dav, list, 'Fill the can')).toContain('STATUS:NEEDS-ACTION')

  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: /^Water plants/ }).click()
  await editor(app).getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(editor(app)).toHaveCount(0)
  await expect(app.getByText('No open tasks.', { exact: true })).toBeVisible()
  await expect.poll(async () => (await stored(dav, list)).length).toBe(0)
})

test('completing an imported weekly task keeps its details and reminder and reopens its completed step', async ({ app, user }) => {
  const dav = new Dav(user)
  const list = await dav.mkcalendar('garden', 'Garden', 'VTODO')
  const task = contract.cases.find(entry => entry.uid === 'plant-care')!
  const description = 'DESCRIPTION:' + task.notes!.replaceAll(',', '\\,')
  const parent = todo(task.uid, [
    `SUMMARY:${task.summary}`, description, `DTSTART;VALUE=DATE:${task.start}`, `DUE;VALUE=DATE:${task.due}`,
    `RRULE:${task.rule}`, 'STATUS:NEEDS-ACTION', 'SEQUENCE:7', ...task.extra,
  ])
  const relation = `RELATED-TO;RELTYPE=PARENT:${task.uid}`
  const child = todo('fill-pot', [
    'SUMMARY:Fill pot', relation, 'STATUS:COMPLETED', 'PERCENT-COMPLETE:100', 'COMPLETED:20260202T080000Z',
  ])
  await dav.put(`${list}plants.ics`, parent, 'text/calendar')
  await dav.put(`${list}pot.ics`, child, 'text/calendar')
  await openTasks(app)
  await app.getByRole('checkbox', { name: `Done: ${task.summary}`, exact: true }).click()
  await expect.poll(() => find(dav, list, task.summary)).toContain(`DUE;VALUE=DATE:${task.nextDue}`)
  await expect.poll(() => find(dav, list, 'Fill pot')).toContain('STATUS:NEEDS-ACTION')
  const objects = await stored(dav, list)
  expect(objects).toHaveLength(2)
  const current = objects.find(raw => raw.includes(`UID:${task.uid}\r\n`))!.split('\r\n')
  expect(current).toEqual(expect.arrayContaining([
    `SUMMARY:${task.summary}`, description, 'SEQUENCE:8', 'STATUS:NEEDS-ACTION',
    `DTSTART;VALUE=DATE:${task.next}`, `DUE;VALUE=DATE:${task.nextDue}`,
    `RRULE:FREQ=WEEKLY;COUNT=${task.remaining}`, ...task.extra,
  ]))
  const step = objects.find(raw => raw.includes('UID:fill-pot\r\n'))!.split('\r\n')
  expect(step).toEqual(expect.arrayContaining(['SUMMARY:Fill pot', relation, 'STATUS:NEEDS-ACTION']))
  for (const lines of [current, step]) {
    expect(lines.filter(line => line.startsWith('STATUS:'))).toEqual(['STATUS:NEEDS-ACTION'])
    expect(lines.filter(line => /^(COMPLETED|PERCENT-COMPLETE):/.test(line))).toEqual([])
  }
})

test('a task from another app keeps its own properties, is completed, and a change made elsewhere is not overwritten', async ({ app, user }) => {
  const dav = new Dav(user)
  const list = await dav.mkcalendar('chores', 'Chores', 'VTODO')
  const href = `${list}tax.ics`
  await dav.put(href, todo('tax-1', ['SUMMARY:Tax return', 'PRIORITY:1', 'X-OTHER-APP:keep me', 'CATEGORIES:office']), 'text/calendar')
  await openTasks(app)

  await app.getByRole('button', { name: /^Tax return/ }).click()
  await editor(app).getByLabel('Title').fill('Tax return 2029')
  await editor(app).getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => find(dav, list, 'Tax return 2029')).toContain('X-OTHER-APP:keep me')
  expect(await find(dav, list, 'Tax return 2029')).toContain('PRIORITY:1')
  expect(await find(dav, list, 'Tax return 2029')).toContain('CATEGORIES:office')

  await app.getByRole('checkbox', { name: 'Done: Tax return 2029' }).click()
  await expect.poll(() => find(dav, list, 'Tax return 2029')).toContain('STATUS:COMPLETED')
  await app.getByRole('button', { name: 'Completed (1)' }).click()
  await expect(app.getByRole('checkbox', { name: 'Done: Tax return 2029' })).toBeChecked()

  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.locator('.calendar')).toBeVisible()
  await expect(app.locator('.calendar')).not.toContainText('Chores')
})

test.describe('a conflict', () => {
  test.use({ allowApiErrors: [[/api\/tasks\/item.*409/, /status of 409/], { scope: 'test' }] })

  test('a task changed elsewhere since it was read is left as it is', async ({ app, user }) => {
    const dav = new Dav(user)
    const list = await dav.mkcalendar('chores', 'Chores', 'VTODO')
    await dav.put(`${list}a.ics`, todo('a', ['SUMMARY:Call the bank']), 'text/calendar')
    await openTasks(app)
    await app.getByRole('button', { name: /^Call the bank/ }).click()
    await dav.put(`${list}a.ics`, todo('a', ['SUMMARY:Call the bank today']), 'text/calendar')
    await editor(app).getByLabel('Title').fill('Call Erika Muster')
    await editor(app).getByRole('button', { name: 'Save' }).click()
    await expect(app.getByText('It was changed elsewhere meanwhile. Open it again.')).toBeVisible()
    await expect(app.getByRole('button', { name: /^Call the bank today/ })).toBeVisible()
    expect(await find(dav, list, 'Call the bank today')).not.toBe('')
    expect(await stored(dav, list)).toHaveLength(1)
    app.once('dialog', d => d.accept())
    const deletion = app.waitForResponse(r => r.url().includes('/api/tasks/item') && r.request().method() === 'DELETE')
    await editor(app).getByRole('button', { name: 'Delete', exact: true }).click()
    expect((await deletion).status()).toBe(409)
    expect(await find(dav, list, 'Call the bank today')).not.toBe('')
  })
})

test('a task reminder shows the banner', async ({ app, user }) => {
  const dav = new Dav(user)
  const list = await dav.mkcalendar('chores', 'Chores', 'VTODO')
  const due = new Date(Date.now() + 10 * 60_000).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
  await dav.put(`${list}r.ics`, todo('r', ['SUMMARY:Take out the bins', `DUE:${due}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER;RELATED=END:-PT15M', 'END:VALARM']), 'text/calendar')
  await app.reload()
  await expect(app.getByRole('region', { name: 'Reminders' })).toContainText('Take out the bins')
})

test('imported duration and custom recurrence can advance weekly', async ({ app, user }) => {
  const dav = new Dav(user)
  const list = await dav.mkcalendar('chores', 'Chores', 'VTODO')
  await dav.put(`${list}plants.ics`, todo('plants', ['SUMMARY:Feed plants', `DTSTART:${compact(day(1))}T090000Z`, 'DURATION:PT2H', 'RRULE:FREQ=DAILY', `RDATE:${compact(day(3))}T090000Z`]), 'text/calendar')
  await openTasks(app)
  await app.getByRole('button', { name: /^Feed plants/ }).click()
  await expect(editor(app).getByLabel('Due time')).toHaveValue('11:00')
  await editor(app).getByRole('combobox', { name: 'Repeat', exact: true }).selectOption({ label: 'Weekly' })
  await editor(app).getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => find(dav, list, 'Feed plants')).toContain('RRULE:FREQ=WEEKLY')
  expect(await find(dav, list, 'Feed plants')).not.toContain('RDATE:')
  await app.getByRole('checkbox', { name: 'Done: Feed plants' }).click()
  await expect.poll(() => find(dav, list, 'Feed plants')).toContain(`DTSTART:${compact(day(8))}T090000Z`)
})
