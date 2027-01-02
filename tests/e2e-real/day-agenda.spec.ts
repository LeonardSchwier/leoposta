import { test, expect } from './fixtures'
import { Dav, ics } from './dav'
import { calendarDate, calendarZone } from './calendar-day'
import type { Page } from '@playwright/test'

test.use({ timezoneId: calendarZone })

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

test('day view places events on the hours, a click on an hour creates one there, agenda lists them', async ({ app, user }) => {
  await checkDay(app, user, calendarDate())
})

test('the first calendar day of the new year in Berlin starts while UTC is still Sunday', async ({ app, user }) => {
  const instant = new Date('2023-12-31T23:30:00Z')
  await app.clock.setFixedTime(instant)
  expect(iso(calendarDate(instant))).toBe('2024-01-01')
  await checkDay(app, user, calendarDate(instant))
})

async function checkDay(app: Page, user: string, now: Date) {
  const dav = new Dav(user)
  const cal = await dav.mkcalendar('personal', 'Personal')
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  const at = (d: Date, time: string) => `TZID=Europe/Berlin:${ymd(d)}T${time}`
  await dav.put(`${cal}one.ics`, ics('one', ['SUMMARY:Planning', `DTSTART;${at(now, '090000')}`, `DTEND;${at(now, '103000')}`]), 'text/calendar')
  await dav.put(`${cal}two.ics`, ics('two', ['SUMMARY:Call', `DTSTART;${at(now, '100000')}`, `DTEND;${at(now, '110000')}`]), 'text/calendar')
  await dav.put(`${cal}three.ics`, ics('three', ['SUMMARY:Trip', `DTSTART;VALUE=DATE:${ymd(tomorrow)}`]), 'text/calendar')
  for (let i = 0; i < 9; i++) await dav.put(`${cal}all${i}.ics`, ics(`all${i}`, [`SUMMARY:Busy ${i}`, `DTSTART;VALUE=DATE:${ymd(now)}`]), 'text/calendar')
  await dav.put(`${cal}long.ics`, ics('long', ['SUMMARY:Workshop', `DTSTART;${at(now, '140000')}`, `DTEND;${at(now, '230000')}`]), 'text/calendar')
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const views = app.getByRole('group', { name: 'View' })
  await views.getByRole('button', { name: 'Day' }).click()

  const day = app.locator(`.grid.week .cell[data-date="${iso(now)}"]`)
  await expect(app.locator('.grid.week .cell')).toHaveCount(1)
  const planning = day.locator('.chip', { hasText: 'Planning' })
  const call = day.locator('.chip', { hasText: 'Call' })
  await expect(planning).toContainText('09:00')
  await expect(planning).toBeInViewport()
  await expect.poll(async () => {
    const [a, b] = [await planning.boundingBox(), await call.boundingBox()]
    return a && b ? [Math.round(b.y - a.y), Math.round(a.height), b.x >= a.x + a.width - 1] : null
  }).toEqual([48, 71, true])

  await day.locator('.timeline').click({ position: { x: 20, y: 13 * 48 + 10 } })
  await expect(app.getByLabel('Start time')).toHaveValue('13:00')
  await expect(app.getByLabel('End time')).toHaveValue('14:00')
  await app.getByLabel('Title', { exact: true }).fill('Lunch')
  await app.getByRole('button', { name: 'Create' }).click()
  await expect(day.locator('.chip', { hasText: 'Lunch' })).toContainText('13:00')
  expect(Object.values(await dav.list(cal)).filter((o) => o.includes('SUMMARY:Lunch'))).toHaveLength(1)

  await app.getByRole('button', { name: 'Next day' }).click()
  await expect(app.locator(`.cell[data-date="${iso(tomorrow)}"] .all-day .chip`)).toContainText('Trip')
  await app.getByRole('button', { name: 'Previous day' }).click()

  await expect(day.locator('.all-day .chip')).toHaveCount(9)
  await expect.poll(async () => (await day.locator('.all-day').boundingBox())?.height).toBeLessThanOrEqual(93)
  const workshop = day.locator('.chip', { hasText: 'Workshop' })
  await expect.poll(async () => {
    const [box, label] = [await workshop.boundingBox(), await workshop.locator('.chip-time').boundingBox()]
    return box && label ? label.y - box.y < 12 : null
  }).toBe(true)

  await views.getByRole('button', { name: 'Agenda' }).click()
  const agenda = app.getByTestId('agenda-view')
  await expect(agenda.locator(`section[data-date="${iso(now)}"] .what`)).toContainText(['Planning', 'Call', 'Lunch', 'Workshop'])
  await expect(agenda.locator(`section[data-date="${iso(tomorrow)}"] .row`)).toContainText('All day')
  await agenda.getByRole('button', { name: /Planning/ }).click()
  await expect(app.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue('Planning')
  await app.keyboard.press('Escape')
  await app.getByRole('button', { name: 'Next 30 days' }).click()
  await expect(agenda).toContainText('No events in these 30 days.')
}
