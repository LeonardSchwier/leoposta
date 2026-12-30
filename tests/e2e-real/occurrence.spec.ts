import { test, expect } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics } from './dav'

test.use({ timezoneId: calendarZone })

const pad = (n: number) => String(n).padStart(2, '0')

test('one date of a repeating event is changed and another deleted, the rest stays', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const now = calendarDate()
  const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
  await dav.put(`${cal}daily.ics`, ics('daily', ['SUMMARY:Daily', `DTSTART;TZID=Europe/Berlin:${ym.replace('-', '')}10T100000`, `DTEND;TZID=Europe/Berlin:${ym.replace('-', '')}10T103000`, 'RRULE:FREQ=DAILY;COUNT=4']), 'text/calendar')
  const cell = (day: number) => app.locator(`.cell[data-date="${ym}-${day}"]`)
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()

  await cell(11).locator('.chip', { hasText: 'Daily' }).click()
  await app.getByLabel('This date only').check()
  await app.getByLabel('Title').fill('Moved one')
  await app.getByLabel('Start time').fill('14:00')
  await app.getByLabel('End time').fill('14:30')
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect(cell(11).locator('.chip', { hasText: 'Moved one' })).toContainText('14:00')
  await expect(cell(10).locator('.chip', { hasText: 'Daily' })).toContainText('10:00')
  await expect(cell(12).locator('.chip', { hasText: 'Daily' })).toContainText('10:00')

  await cell(12).locator('.chip', { hasText: 'Daily' }).click()
  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: 'Delete this date' }).click()
  await expect(cell(12).locator('.chip')).toHaveCount(0)
  await expect(cell(13).locator('.chip', { hasText: 'Daily' })).toHaveCount(1)
  const stored = Object.values(await dav.list(cal))
  expect(stored).toHaveLength(1)
  expect(stored[0]).toContain('RECURRENCE-ID;TZID=Europe/Berlin:')
  expect(stored[0]).toContain('EXDATE;TZID=Europe/Berlin:')
  expect(stored[0]).toContain('RRULE:FREQ=DAILY;COUNT=4')

  await cell(11).locator('.chip', { hasText: 'Moved one' }).click()
  app.once('dialog', (d) => d.accept())
  await app.getByRole('button', { name: 'Delete this date' }).click()
  await expect(cell(11).locator('.chip')).toHaveCount(0)
  await expect(cell(10).locator('.chip', { hasText: 'Daily' })).toHaveCount(1)
})

test.describe('changed elsewhere', () => {
  test.use({ allowApiErrors: [['/api/calendar/event -> 409', /status of 409/], { scope: 'test' }] })
  test('deleting one date does not overwrite a change made on another device', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
    const event = (title: string) => ics('daily', [`SUMMARY:${title}`, `DTSTART:${ym.replace('-', '')}10T100000Z`, `DTEND:${ym.replace('-', '')}10T103000Z`, 'RRULE:FREQ=DAILY;COUNT=3'])
    await dav.put(`${cal}daily.ics`, event('Daily'), 'text/calendar')
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await app.locator(`.cell[data-date="${ym}-11"] .chip`).click()
    await dav.put(`${cal}daily.ics`, event('Renamed elsewhere'), 'text/calendar')
    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: 'Delete this date' }).click()
    await expect(app.getByText('changed elsewhere')).toBeVisible()
    expect(Object.values(await dav.list(cal))[0]).toContain('Renamed elsewhere')
    expect(Object.values(await dav.list(cal))[0]).not.toContain('EXDATE')
  })
})
