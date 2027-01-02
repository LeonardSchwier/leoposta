import { test, expect } from './fixtures'
import { Dav, ics, ymd } from './dav'
import { calendarDate, calendarZone } from './calendar-day'

test.use({ timezoneId: calendarZone })

test('moving an event retires its old address before the calendar refresh arrives', async ({ app, user }) => {
  const dav = new Dav(user)
  const home = await dav.mkcalendar('home', 'Home')
  const work = await dav.mkcalendar('work', 'Work')
  const day = calendarDate()
  day.setDate(13)
  await dav.put(home + 'source.ics', ics('project', ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Planning']), 'text/calendar')
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const event = (name: string) => app.locator('.chip', { hasText: name })
  await event('Planning').click()
  await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let received = false
  await app.route(url => url.pathname === '/api/calendar/events' && url.searchParams.get('calendar') === work && !url.searchParams.has('background'), async route => {
    const response = await route.fetch()
    received = response.ok()
    await released
    await route.fulfill({ response })
  }, { times: 1 })
  try {
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(() => received).toBe(true)
    await expect(app.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0)
    await expect(event('Planning')).toHaveCount(0)
    expect(await dav.list(home)).toEqual({})
    expect(Object.values(await dav.list(work))).toHaveLength(1)
  } finally {
    release()
  }
  await event('Planning').click()
  await expect(app.getByLabel('Target calendar')).toHaveValue(work)
  await app.getByLabel('Title').fill('Revised')
  await app.getByRole('button', { name: 'Save changes' }).click()
  await expect(event('Revised')).toBeVisible()
  expect(await dav.list(home)).toEqual({})
  const stored = Object.values(await dav.list(work))
  expect(stored).toHaveLength(1)
  expect(stored[0]).toContain('SUMMARY:Revised')
  expect(stored[0]).toContain('UID:project')
})
