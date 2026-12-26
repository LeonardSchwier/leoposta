import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { Dav, ics } from './dav'

test.use({ timezoneId: 'UTC' })

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z'
const banner = (app: Page) => app.getByRole('region', { name: 'Reminders' })

async function openCalendar(app: Page) {
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.locator('.calendar')).toBeVisible()
}

test('a reminder set in the editor is stored in the event, shown once and can be changed', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const soon = new Date(Date.now() + 10 * 60_000)
  const day = soon.toISOString().slice(0, 10)
  await openCalendar(app)
  await app.getByRole('button', { name: '+ New event' }).click()
  await app.getByLabel('Title').fill('Stand-up')
  await app.getByLabel('Start', { exact: true }).fill(day)
  await app.getByLabel('Start time').fill(soon.toISOString().slice(11, 16))
  await app.getByLabel('End', { exact: true }).fill(new Date(soon.getTime() + 1_800_000).toISOString().slice(0, 10))
  await app.getByLabel('End time').fill(new Date(soon.getTime() + 1_800_000).toISOString().slice(11, 16))
  await app.getByRole('combobox', { name: 'Reminder' }).selectOption({ label: '15 minutes before' })
  await app.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(banner(app)).toContainText('Stand-up')
  await app.reload()
  await expect(banner(app)).toContainText('Stand-up')
  const stored = Object.values(await dav.list(cal))[0]
  expect(stored).toContain('BEGIN:VALARM')
  expect(stored).toContain('TRIGGER:-PT15M')

  await banner(app).getByRole('button', { name: 'Dismiss' }).click()
  await expect(banner(app)).toHaveCount(0)
  await app.reload()
  await openCalendar(app)
  await app.locator('.chip', { hasText: 'Stand-up' }).first().click()
  await expect(app.getByRole('combobox', { name: 'Reminder' })).toHaveValue('-900')
  await expect(banner(app)).toHaveCount(0)
  await app.getByRole('combobox', { name: 'Reminder' }).selectOption({ label: 'None' })
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(async () => Object.values(await dav.list(cal))[0]).not.toContain('VALARM')
})

test('a reminder of an event made elsewhere is shown, and an edit keeps its alarms', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const start = Date.now() + 5 * 60_000
  await dav.put(`${cal}elsewhere.ics`, ics('elsewhere', [
    'SUMMARY:Train', `DTSTART:${stamp(start)}`, `DTEND:${stamp(start + 3_600_000)}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:x', 'TRIGGER:-PT30M', 'END:VALARM',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:y', 'TRIGGER:-PT1H', 'END:VALARM'
  ]), 'text/calendar')
  await app.reload()
  await expect(banner(app).getByRole('button', { name: 'Dismiss' })).toHaveCount(2)
  await openCalendar(app)
  await app.locator('.chip', { hasText: 'Train' }).first().click()
  await expect(app.getByRole('combobox', { name: 'Reminder' })).toHaveValue('keep')
  await app.getByLabel('Title').fill('Train home')
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(async () => Object.values(await dav.list(cal))[0]).toContain('SUMMARY:Train home')
  expect(Object.values(await dav.list(cal))[0].match(/BEGIN:VALARM/g)).toHaveLength(2)
})

test('deleting an event takes its reminder away', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const start = Date.now() + 5 * 60_000
  await dav.put(`${cal}gone.ics`, ics('gone', ['SUMMARY:Call', `DTSTART:${stamp(start)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:x', 'TRIGGER:-PT30M', 'END:VALARM']), 'text/calendar')
  await app.reload()
  await expect(banner(app)).toContainText('Call')
  await openCalendar(app)
  await app.locator('.chip', { hasText: 'Call' }).first().click()
  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(banner(app)).toHaveCount(0)
})
