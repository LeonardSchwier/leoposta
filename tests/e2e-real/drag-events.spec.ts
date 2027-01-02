import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics } from './dav'

test.use({ timezoneId: calendarZone })

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

async function drag(page: Page, from: Locator, dx: number, dy: number) {
  const box = (await from.boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + Math.min(box.height / 2, 8)]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}

test('an event is dragged to another time and day and resized; a repeating one only for that date', async ({ app, user }) => {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const now = calendarDate()
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
  const day = (n: number) => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + n)
  const at = (d: Date, time: string) => `TZID=Europe/Berlin:${ymd(d)}T${time}`
  await dav.put(`${cal}one.ics`, ics('one', ['SUMMARY:Review', `DTSTART;${at(day(1), '090000')}`, `DTEND;${at(day(1), '100000')}`, 'CATEGORIES:kept']), 'text/calendar')
  await dav.put(`${cal}rep.ics`, ics('rep', ['SUMMARY:Standup', `DTSTART;${at(day(0), '120000')}`, `DTEND;${at(day(0), '123000')}`, 'RRULE:FREQ=DAILY;COUNT=3']), 'text/calendar')
  await dav.put(`${cal}meet.ics`, ics('meet', ['SUMMARY:Board', `DTSTART;${at(day(4), '090000')}`, `DTEND;${at(day(4), '100000')}`, 'ATTENDEE:urn:uuid:room-1']), 'text/calendar')
  const stored = async (uid: string) => Object.values(await dav.list(cal)).find((o) => o.includes(`UID:${uid}`))!
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Week' }).click()
  const column = (n: number) => app.locator(`.grid.week .cell[data-date="${iso(day(n))}"]`)
  const review = app.locator('.chip.timed', { hasText: 'Review' })
  await expect(review).toContainText('09:00')

  const width = (await column(1).boundingBox())!.width
  await drag(app, review, width, 48)
  await expect(column(2).locator('.chip', { hasText: 'Review' })).toContainText('10:00')
  await expect.poll(() => stored('one')).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(day(2))}T100000`)
  expect(await stored('one')).toContain('CATEGORIES:kept')
  await expect(app.getByRole('dialog')).toHaveCount(0)

  await drag(app, column(4).locator('.chip', { hasText: 'Board' }), 0, 48)
  await expect(app.getByTestId('toast')).toContainText('This is a meeting')
  expect(await stored('meet')).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(day(4))}T090000`)

  const held = (await review.boundingBox())!
  await app.mouse.move(held.x + held.width / 2, held.y + 8)
  await app.mouse.down()
  await app.mouse.move(held.x + held.width / 2, held.y + 104, { steps: 4 })
  await expect(app.getByTestId('drag-ghost')).toBeVisible()
  await app.keyboard.press('Escape')
  await expect(app.getByTestId('drag-ghost')).toHaveCount(0)
  await app.mouse.up()
  await expect(review).toContainText('10:00')
  await expect(app.getByRole('dialog')).toHaveCount(0)

  const handle = review.locator('.resize')
  const before = (await handle.boundingBox())!
  await drag(app, handle, 8 - (before.x + before.width / 2), 48)
  await expect(review).toHaveCSS('height', '47px')
  expect(await stored('one')).toContain(`DTEND;TZID=Europe/Berlin:${ymd(day(2))}T110000`)
  const h = (await handle.boundingBox())!
  await app.mouse.move(h.x + h.width / 2, h.y + h.height / 2)
  await app.mouse.down()
  await app.mouse.move(h.x + h.width / 2, h.y + h.height / 2 + 24, { steps: 4 })
  await app.mouse.up()
  await expect.poll(() => stored('one')).toContain(`DTEND;TZID=Europe/Berlin:${ymd(day(2))}T113000`)

  app.once('dialog', (d) => d.accept())
  await drag(app, column(1).locator('.chip', { hasText: 'Standup' }), 0, 96)
  await expect(column(1).locator('.chip', { hasText: 'Standup' })).toContainText('14:00')
  await expect(column(0).locator('.chip', { hasText: 'Standup' })).toContainText('12:00')
  await expect(column(2).locator('.chip', { hasText: 'Standup' })).toContainText('12:00')
  expect(await stored('rep')).toContain('RECURRENCE-ID;TZID=Europe/Berlin:')

  await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click()
  const cell = (n: number) => app.locator(`.cell[data-date="${iso(day(n))}"]`)
  const from = (await cell(2).locator('.chip', { hasText: 'Review' }).boundingBox())!
  const to = (await cell(3).boundingBox())!
  await drag(app, cell(2).locator('.chip', { hasText: 'Review' }), to.x + to.width / 2 - (from.x + from.width / 2), 0)
  await expect(cell(3).locator('.chip', { hasText: 'Review' })).toContainText('10:00')
  await expect.poll(() => stored('one')).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(day(3))}T100000`)
  await expect(app.getByRole('dialog')).toHaveCount(0)
})
