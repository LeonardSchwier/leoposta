import { test, expect, TOKEN, accountBody } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import type { Page } from '@playwright/test'

const H = { 'x-leoposta-token': TOKEN }
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

test.use({ timezoneId: calendarZone })

async function openCalendar(app: Page) {
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.locator('.calendar')).toBeVisible()
}
async function saveUpdatedEvent(app: Page) {
  const write = app.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/calendar/event')
  await app.getByRole('button', { name: 'Save changes' }).click()
  expect((await write).ok()).toBe(true)
  await expect(app.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0)
  await expect(app.getByTestId('toast')).toContainText('Event updated')
}

const cell = (app: Page, d: Date) => app.locator(`.cell[data-date="${iso(d)}"]`)

test.describe('calendar', () => {
  test('discovers calendars; create, edit and delete a timed event on the server', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    await dav.mkcalendar('work', 'Work')
    await openCalendar(app)
    await expect(app.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()
    await expect(app.locator('.cal-item', { hasText: 'Work' })).toBeVisible()

    const day = calendarDate(); day.setDate(12)
    await cell(app, day).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    await app.getByLabel('Target calendar').selectOption({ label: 'Personal' })
    await app.getByLabel('Title').fill('Dentist, Dr. Müller')
    await app.getByLabel('Start time').fill('09:30')
    await app.getByLabel('End time').fill('10:15')
    await app.getByLabel('Location').fill('Praxis; 2nd floor')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    const chip = cell(app, day).locator('.chip', { hasText: 'Dentist, Dr. Müller' })
    await expect(chip).toContainText('09:30')

    let objs = Object.values(await dav.list(cal))
    expect(objs).toHaveLength(1)
    const body = objs[0].replace(/\r?\n[ \t]/g, '')
    expect(body).toContain('SUMMARY:Dentist\\, Dr. Müller')
    expect(body).toContain('LOCATION:Praxis\\; 2nd floor')
    const startUtc = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), 9, 30) - berlinOffsetMin(day) * 60_000)
    expect(body).toContain(`DTSTART:${startUtc.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`)

    await chip.click()
    await expect(app.getByRole('heading', { name: 'Edit event' })).toBeVisible()
    await expect(app.getByLabel('Title')).toHaveValue('Dentist, Dr. Müller')
    await expect(app.getByLabel('Start time')).toHaveValue('09:30')
    await app.getByLabel('Title').fill('Dentist moved')
    await app.getByLabel('Start time').fill('11:00')
    await app.getByLabel('End time').fill('11:30')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(cell(app, day).locator('.chip', { hasText: 'Dentist moved' })).toContainText('11:00')
    objs = Object.values(await dav.list(cal))
    expect(objs).toHaveLength(1)
    expect(objs[0]).toContain('SUMMARY:Dentist moved')

    await cell(app, day).locator('.chip', { hasText: 'Dentist moved' }).click()
    await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.getByRole('dialog', { name: 'Edit event' })).toHaveCount(0)
    await expect.poll(async () => Object.values(await dav.list(cal)).length).toBe(0)
    await expect(cell(app, day).locator('.chip', { hasText: 'Dentist moved' })).toHaveCount(1)
    expect(Object.values(await dav.list(`${dav.base}work/`))).toHaveLength(1)

    await cell(app, day).locator('.chip', { hasText: 'Dentist moved' }).click()
    app.once('dialog', (d) => d.accept())
    await app.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(cell(app, day).locator('.chip')).toHaveCount(0)
    expect(Object.values(await dav.list(`${dav.base}work/`))).toHaveLength(0)
  })

  test('all-day (multi-day), TZID, UTC and recurring events are placed on the right local days; month/week navigation', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const y = now.getFullYear(), m = now.getMonth()
    const d = (day: number, month = m) => new Date(y, month, day)
    await dav.put(`${cal}allday.ics`, ics('allday-1', [`DTSTART;VALUE=DATE:${ymd(d(3))}`, `DTEND;VALUE=DATE:${ymd(d(6))}`, 'SUMMARY:Holiday trip']), 'text/calendar')
    const nyDay = m === 2 ? 2 : 8
    await dav.put(`${cal}ny.ics`, ics('ny-1', [
      `DTSTART;TZID=America/New_York:${ymd(d(nyDay))}T090000`, `DTEND;TZID=America/New_York:${ymd(d(nyDay))}T100000`, 'SUMMARY:NY call'
    ]), 'text/calendar')
    await dav.put(`${cal}utc.ics`, ics('utc-1', [`DTSTART:${ymd(d(14))}T233000Z`, `DTEND:${ymd(d(15))}T000000Z`, 'SUMMARY:Late UTC']), 'text/calendar')
    await dav.put(`${cal}weekly.ics`, ics('weekly-1', [
      `DTSTART;VALUE=DATE:${ymd(d(1))}`, 'RRULE:FREQ=WEEKLY;COUNT=4', `EXDATE;VALUE=DATE:${ymd(d(15))}`, 'SUMMARY:Weekly review'
    ]), 'text/calendar')
    await dav.put(`${cal}next.ics`, ics('next-1', [`DTSTART:${ymd(d(10, m + 1))}T100000Z`, `DTEND:${ymd(d(10, m + 1))}T110000Z`, 'SUMMARY:Next month thing']), 'text/calendar')

    await openCalendar(app)
    for (const day of [3, 4, 5]) await expect(cell(app, d(day)).locator('.chip', { hasText: 'Holiday trip' })).toBeVisible()
    await expect(cell(app, d(6)).locator('.chip', { hasText: 'Holiday trip' })).toHaveCount(0)
    await expect(cell(app, d(nyDay)).locator('.chip', { hasText: 'NY call' })).toContainText('15:00')
    await expect(cell(app, d(15)).locator('.chip', { hasText: 'Late UTC' })).toContainText('00:30')
    await expect(cell(app, d(14)).locator('.chip', { hasText: 'Late UTC' })).toHaveCount(0)
    for (const day of [1, 8, 22]) await expect(cell(app, d(day)).locator('.chip', { hasText: 'Weekly review' })).toContainText('Weekly review ↻')
    await expect(cell(app, d(15)).locator('.chip', { hasText: 'Weekly review' })).toHaveCount(0)
    await expect(cell(app, d(29)).locator('.chip', { hasText: 'Weekly review' })).toHaveCount(0)

    const title = app.getByTestId('cal-title')
    const monthName = (mm: number) => new Date(y, mm, 1).toLocaleString('en-US', { month: 'long' })
    await expect(title).toHaveText(`${monthName(m)} ${y}`)
    await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(title).toHaveText(`${monthName((m + 1) % 12)} ${m === 11 ? y + 1 : y}`)
    await expect(cell(app, d(10, m + 1)).locator('.chip', { hasText: 'Next month thing' })).toBeVisible()
    await app.getByRole('button', { name: 'Previous month', exact: true }).click()
    await expect(title).toHaveText(`${monthName(m)} ${y}`)

    await app.getByRole('button', { name: 'Today', exact: true }).click()
    await app.getByRole('button', { name: 'Week', exact: true }).click()
    await expect(app.locator('.grid.week .cell')).toHaveCount(7)
    const todayCell = cell(app, now)
    await expect(todayCell).toBeVisible()
    await app.getByRole('button', { name: 'Next week', exact: true }).click()
    const nextWeek = new Date(y, m, now.getDate() + 7)
    await expect(cell(app, nextWeek)).toBeVisible()
    await expect(cell(app, now)).toHaveCount(0)
    await app.getByRole('button', { name: 'Previous week', exact: true }).click()
    await expect(cell(app, now)).toBeVisible()
  })

  test('the calendar list can be hidden for more room; the choice survives a reload and New event still works', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    await openCalendar(app)
    const side = app.locator('.cal-side')
    const main = app.locator('.cal-main')
    await expect(side).toBeVisible()
    const wide = (await main.boundingBox())!.width
    const hide = app.getByRole('button', { name: 'Hide calendars' })
    await expect(hide).toHaveAttribute('aria-expanded', 'true')
    await hide.click()
    await expect(side).toHaveCount(0)
    await expect.poll(async () => (await main.boundingBox())!.width).toBeGreaterThan(wide + 150)
    await expect(app.getByRole('button', { name: 'Show calendars' })).toHaveAttribute('aria-expanded', 'false')

    await app.reload()
    await openCalendar(app)
    await expect(side).toHaveCount(0)
    await app.locator('.cal-top').getByRole('button', { name: 'New event' }).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    await app.getByLabel('Title', { exact: true }).fill('Room to breathe')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(app.locator('.chip', { hasText: 'Room to breathe' })).toBeVisible()
    await expect.poll(async () => Object.values(await dav.list(cal)).some((b) => b.includes('SUMMARY:Room to breathe'))).toBe(true)

    await app.getByRole('button', { name: 'Show calendars' }).click()
    await expect(side).toBeVisible()
    await expect(side.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()
  })

  test('a day clicked while the calendars are still loading opens the new event once they are there', async ({ app, user }) => {
    const dav = new Dav(user)
    await dav.mkcalendar('personal', 'Personal')
    let release: () => void = () => {}
    const loaded = new Promise<void>((r) => { release = r })
    await app.route('**/api/calendar/calendars', async (route) => { await loaded; await route.continue() })
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    const day = calendarDate(); day.setDate(17)
    await cell(app, day).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toHaveCount(0)
    release()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    await expect(app.getByLabel('Start', { exact: true })).toHaveValue(iso(day))
  })

  test('the Attendees field looks like the other fields and its address reaches the event on the server', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    await openCalendar(app)
    const day = calendarDate(); day.setDate(14)
    await cell(app, day).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    const look = (label: string) => app.getByLabel(label, { exact: true }).evaluate((el) => {
      const c = getComputedStyle(el)
      return [c.borderTopWidth, c.borderTopStyle, c.borderTopColor, c.borderTopLeftRadius, c.paddingLeft, c.paddingTop, c.fontSize, c.backgroundColor, c.color, (el as HTMLElement).offsetHeight, (el as HTMLElement).offsetWidth]
    })
    expect(await look('Attendees')).toEqual(await look('Location'))
    await app.getByLabel('Title', { exact: true }).fill('Planning')
    await app.getByLabel('Attendees', { exact: true }).fill('erika@example.test')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(cell(app, day).locator('.chip', { hasText: 'Planning' })).toBeVisible()
    const body = Object.values(await dav.list(cal))[0].replace(/\r?\n[ \t]/g, '')
    expect(body).toMatch(/ATTENDEE[^:\r\n]*:mailto:erika@example\.test/i)
  })

  test('creates an all-day event and edits one occurrence of a series without losing the rule', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const d = (day: number) => new Date(now.getFullYear(), now.getMonth(), day)
    await dav.put(`${cal}series.ics`, ics('series-1', [`DTSTART:${ymd(d(2))}T080000Z`, `DTEND:${ymd(d(2))}T083000Z`, 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Standup']), 'text/calendar')
    await openCalendar(app)

    await app.getByRole('button', { name: '+ New event' }).click()
    await app.getByLabel('Title').fill('Conference')
    await app.getByLabel('All-day').check()
    await app.getByLabel('Start', { exact: true }).fill(iso(d(20)))
    await app.getByLabel('End', { exact: true }).fill(iso(d(21)))
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    for (const day of [20, 21]) await expect(cell(app, d(day)).locator('.chip', { hasText: 'Conference' })).toBeVisible()
    await expect(cell(app, d(22)).locator('.chip', { hasText: 'Conference' })).toHaveCount(0)
    const conf = Object.values(await dav.list(cal)).find((o) => o.includes('Conference'))!
    expect(conf).toContain(`DTSTART;VALUE=DATE:${ymd(d(20))}`)
    expect(conf).toContain(`DTEND;VALUE=DATE:${ymd(d(22))}`)

    await cell(app, d(9)).locator('.chip', { hasText: 'Standup' }).click()
    await expect(app.getByText('This is a repeating event')).toBeVisible()
    await app.getByLabel('Title').fill('Standup (renamed)')
    await app.getByRole('button', { name: 'Save changes' }).click()
    for (const day of [2, 9, 16]) await expect(cell(app, d(day)).locator('.chip', { hasText: 'Standup (renamed)' })).toBeVisible()
    const objs = Object.values(await dav.list(cal))
    expect(objs).toHaveLength(2)
    const series = objs.find((o) => o.includes('series-1'))!
    expect(series).toContain('RRULE:FREQ=WEEKLY;COUNT=3')
    expect(series).toContain(`DTSTART:${ymd(d(2))}T080000Z`)
  })

  test('creates a weekly Mon/Wed series with COUNT, edits it to monthly with UNTIL, then to Never', async ({ app, user }) => {
    test.setTimeout(150_000)
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const y = now.getFullYear(), m = now.getMonth()
    const first = new Date(y, m, 1)
    const mon = new Date(y, m, 1 + ((8 - first.getDay()) % 7))
    const plus = (n: number) => new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + n)
    const veventOf = async () => {
      const objs = Object.values(await dav.list(cal))
      expect(objs).toHaveLength(1)
      const body = objs[0].replace(/\r?\n[ \t]/g, '')
      return { body, vevent: body.slice(body.indexOf('BEGIN:VEVENT')) }
    }
    await openCalendar(app)
    await expect(app.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()

    await cell(app, mon).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    await app.getByLabel('Title').fill('Gym')
    await app.getByLabel('Start time').fill('09:00')
    await app.getByLabel('End time').fill('09:45')
    await app.getByLabel('Repeat', { exact: true }).selectOption('WEEKLY')
    await expect(app.getByLabel('Monday')).toBeChecked()
    await expect(app.getByLabel('Wednesday')).not.toBeChecked()
    await app.getByLabel('Wednesday').focus()
    await app.keyboard.press('Space')
    await expect(app.getByLabel('Wednesday')).toBeChecked()
    await app.getByLabel('Ends').selectOption('count')
    await app.getByLabel('Occurrences').fill('4')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(app.getByTestId('toast')).toContainText('Event created')

    let { body, vevent } = await veventOf()
    expect(vevent).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=4')
    expect(vevent).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(mon)}T090000`)
    expect(vevent).toContain(`DTEND;TZID=Europe/Berlin:${ymd(mon)}T094500`)
    expect(body).toMatch(/BEGIN:VTIMEZONE\r?\nTZID:Europe\/Berlin/)
    expect(body.indexOf('BEGIN:VTIMEZONE')).toBeLessThan(body.indexOf('BEGIN:VEVENT'))

    for (const n of [0, 2, 7, 9]) await expect(cell(app, plus(n)).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    for (const n of [0, 2, 7, 9]) await expect(cell(app, plus(n)).locator('.chip', { hasText: 'Gym' })).toContainText('↻')
    for (const n of [1, 3, 14, 16]) await expect(cell(app, plus(n)).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)

    await app.getByRole('button', { name: 'Week', exact: true }).click()
    const weekMon = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7))
    const weeks = Math.round((mon.getTime() - weekMon(now).getTime()) / (7 * 86_400_000))
    for (let i = 0; i < Math.abs(weeks); i++) await app.getByRole('button', { name: weeks > 0 ? 'Next week' : 'Previous week' }).click()
    await expect(cell(app, mon)).toBeVisible()
    await expect(cell(app, mon).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    await expect(cell(app, plus(2)).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    await expect(cell(app, plus(1)).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)
    await app.getByRole('button', { name: 'Next week', exact: true }).click()
    await expect(cell(app, plus(7)).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    await expect(cell(app, plus(9)).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    await app.getByRole('button', { name: 'Next week', exact: true }).click()
    await expect(cell(app, plus(14))).toBeVisible()
    await expect(cell(app, plus(14)).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)
    await app.getByRole('button', { name: 'Month', exact: true }).click()
    await app.getByRole('button', { name: 'Today', exact: true }).click()

    await cell(app, plus(7)).locator('.chip', { hasText: 'Gym' }).click()
    await expect(app.getByRole('heading', { name: 'Edit event' })).toBeVisible()
    await expect(app.getByLabel('Repeat', { exact: true })).toHaveValue('WEEKLY')
    await expect(app.getByLabel('Monday')).toBeChecked()
    await expect(app.getByLabel('Wednesday')).toBeChecked()
    await expect(app.getByLabel('Ends')).toHaveValue('count')
    await expect(app.getByLabel('Occurrences')).toHaveValue('4')
    await app.getByLabel('Repeat', { exact: true }).selectOption('MONTHLY')
    await expect(app.getByLabel('Repeat', { exact: true }).locator('option:checked')).toHaveText(`Monthly (day ${mon.getDate()})`)
    await app.getByLabel('Ends').selectOption('until')
    const untilDay = new Date(y, m + 1, mon.getDate())
    await app.getByLabel('Repeat until').fill(iso(untilDay))
    await saveUpdatedEvent(app)
    ;({ body, vevent } = await veventOf())
    const untilUtc = new Date(Date.UTC(untilDay.getFullYear(), untilDay.getMonth(), untilDay.getDate(), 23, 59, 59) - berlinOffsetMin(untilDay) * 60_000)
    expect(vevent).toContain(`RRULE:FREQ=MONTHLY;UNTIL=${untilUtc.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`)
    expect(vevent).not.toContain('FREQ=WEEKLY')
    expect(vevent).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(mon)}T090000`)
    await expect(cell(app, mon).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    for (const n of [2, 7, 9]) await expect(cell(app, plus(n)).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)
    await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(cell(app, untilDay).locator('.chip', { hasText: 'Gym' })).toContainText('09:00')
    await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(cell(app, new Date(y, m + 2, mon.getDate()))).toBeVisible()
    await expect(cell(app, new Date(y, m + 2, mon.getDate())).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)
    await app.getByRole('button', { name: 'Today', exact: true }).click()

    await cell(app, mon).locator('.chip', { hasText: 'Gym' }).click()
    await expect(app.getByLabel('Repeat', { exact: true })).toHaveValue('MONTHLY')
    await expect(app.getByLabel('Ends')).toHaveValue('until')
    await expect(app.getByLabel('Repeat until')).toHaveValue(iso(untilDay))
    await app.getByLabel('Repeat', { exact: true }).selectOption('NONE')
    await expect(app.getByLabel('Ends')).toHaveCount(0)
    await saveUpdatedEvent(app)
    ;({ vevent } = await veventOf())
    expect(vevent).not.toContain('RRULE')
    expect(vevent).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(mon)}T090000`)
    const chip = cell(app, mon).locator('.chip', { hasText: 'Gym' })
    await expect(chip).toContainText('09:00')
    await expect(chip).not.toContainText('↻')
    await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(cell(app, untilDay)).toBeVisible()
    await expect(cell(app, untilDay).locator('.chip', { hasText: 'Gym' })).toHaveCount(0)
  })

  test('creates an all-day yearly event ending on a date; a rule the control cannot show stays as it is', async ({ app, user }) => {
    test.setTimeout(150_000)
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const y = now.getFullYear(), m = now.getMonth()
    const day = new Date(y, m, 10)
    const firstMon = new Date(y, m, 1 + ((8 - new Date(y, m, 1).getDay()) % 7))
    await dav.put(`${cal}custom.ics`, ics('custom-1', [`DTSTART:${ymd(firstMon)}T120000Z`, `DTEND:${ymd(firstMon)}T130000Z`, 'RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1', 'SUMMARY:First Monday']), 'text/calendar')
    await openCalendar(app)
    await expect(app.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()

    await cell(app, day).click()
    await app.getByLabel('Title').fill('Anniversary')
    await app.getByLabel('All-day').check()
    await app.getByLabel('Repeat', { exact: true }).selectOption('YEARLY')
    await app.getByLabel('Ends').selectOption('until')
    const until = new Date(y + 1, m, 10)
    await app.getByLabel('Repeat until').fill(iso(until))
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(app.getByTestId('toast')).toContainText('Event created')
    const ann = Object.values(await dav.list(cal)).find((o) => o.includes('Anniversary'))!
    expect(ann).toContain(`DTSTART;VALUE=DATE:${ymd(day)}`)
    expect(ann).toContain(`RRULE:FREQ=YEARLY;UNTIL=${ymd(until)}`)
    expect(ann).not.toContain('VTIMEZONE')
    await expect(cell(app, day).locator('.chip', { hasText: 'Anniversary' })).toContainText('↻')

    await cell(app, firstMon).locator('.chip', { hasText: 'First Monday' }).click()
    await expect(app.getByLabel('Repeat', { exact: true })).toHaveValue('CUSTOM')
    await expect(app.getByTestId('custom-repeat')).toContainText('FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1')
    await app.getByLabel('Title').fill('First Monday lunch')
    await saveUpdatedEvent(app)
    const custom = Object.values(await dav.list(cal)).find((o) => o.includes('custom-1'))!
    expect(custom).toContain('RRULE:FREQ=MONTHLY;BYDAY=MO;BYSETPOS=1')
    expect(custom).toContain('SUMMARY:First Monday lunch')

    for (let i = 0; i < 12; i++) await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(app.getByTestId('cal-title')).toContainText(String(y + 1))
    await expect(cell(app, until).locator('.chip', { hasText: 'Anniversary' })).toBeVisible()
    for (let i = 0; i < 12; i++) await app.getByRole('button', { name: 'Next month', exact: true }).click()
    await expect(cell(app, new Date(y + 2, m, 10))).toBeVisible()
    await expect(cell(app, new Date(y + 2, m, 10)).locator('.chip', { hasText: 'Anniversary' })).toHaveCount(0)
  })

  test('editing in a series: End follows Start, deleted and changed dates stay, a changed date is edited alone', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const d = (day: number) => ymd(new Date(now.getFullYear(), now.getMonth(), day))
    const at = (day: number, time: string) => `;TZID=Europe/Berlin:${d(day)}T${time}`
    await dav.put(`${cal}s.ics`, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN',
      'BEGIN:VEVENT', 'UID:s', 'DTSTAMP:20260101T000000Z', `DTSTART${at(5, '090000')}`, `DTEND${at(5, '093000')}`, 'RRULE:FREQ=DAILY;COUNT=5', `EXDATE${at(6, '090000')}`, 'SUMMARY:Daily', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:s', 'DTSTAMP:20260101T000000Z', `RECURRENCE-ID${at(7, '090000')}`, `DTSTART${at(7, '140000')}`, `DTEND${at(7, '150000')}`, 'SUMMARY:Special', 'END:VEVENT',
      'END:VCALENDAR', ''].join('\r\n'), 'text/calendar')
    await openCalendar(app)
    const onDay = (day: number) => cell(app, new Date(now.getFullYear(), now.getMonth(), day))
    const body = async () => Object.values(await dav.list(cal))[0].replace(/\r?\n[ \t]/g, '')

    await onDay(8).locator('.chip', { hasText: 'Daily' }).click()
    await app.getByLabel('Start time').fill('10:00')
    await expect(app.getByLabel('End time')).toHaveValue('10:30')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(onDay(8).locator('.chip', { hasText: 'Daily' })).toContainText('10:00')
    await expect(onDay(6).locator('.chip')).toHaveCount(0)
    await expect(onDay(7).locator('.chip')).toHaveCount(1)
    expect(await body()).toContain(`EXDATE;TZID=Europe/Berlin:${d(6)}T100000`)
    expect(await body()).toContain(`RECURRENCE-ID;TZID=Europe/Berlin:${d(7)}T100000`)

    await onDay(7).locator('.chip', { hasText: 'Special' }).click()
    await expect(app.getByText('your edits apply to this date only')).toBeVisible()
    await app.getByLabel('Title', { exact: true }).fill('Special, renamed')
    await app.getByLabel('Title', { exact: true }).press('Enter')
    await expect(onDay(7).locator('.chip', { hasText: 'Special, renamed' })).toBeVisible()
    await expect(onDay(8).locator('.chip', { hasText: 'Daily' })).toBeVisible()
    expect(await body()).toContain('SUMMARY:Daily')
  })

  test('moving an event across the daylight-saving change keeps the wall time', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const year = calendarDate().getFullYear() + 1
    const lastSunday = new Date(year, 2, 31 - new Date(year, 2, 31).getDay())
    const before = new Date(year, 2, lastSunday.getDate() - 1)
    const after = new Date(year, 2, lastSunday.getDate() + 1)
    await dav.put(`${cal}b.ics`, ics('brunch', [`DTSTART;TZID=Europe/Berlin:${ymd(before)}T100000`, `DTEND;TZID=Europe/Berlin:${ymd(before)}T110000`, 'SUMMARY:Brunch']), 'text/calendar')
    await openCalendar(app)
    await app.getByRole('button', { name: 'Year', exact: true }).click()
    await app.getByRole('button', { name: 'Next year', exact: true }).click()
    await app.locator(`.year-cell[data-date="${iso(before)}"] .year-ev`).click()
    await app.getByLabel('Start', { exact: true }).fill(iso(after))
    await expect(app.getByLabel('End', { exact: true })).toHaveValue(iso(after))
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(async () => Object.values(await dav.list(cal))[0]).toContain(`DTSTART;TZID=Europe/Berlin:${ymd(after)}T100000`)
  })

  test('"+N more", the editor keyboard, an unticked target calendar and a named attendee', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const day = new Date(now.getFullYear(), now.getMonth(), 12)
    for (let i = 0; i < 5; i++) await dav.put(`${cal}m${i}.ics`, ics(`m${i}`, [`DTSTART;VALUE=DATE:${ymd(day)}`, `SUMMARY:Item ${i}`]), 'text/calendar')
    await openCalendar(app)
    await cell(app, day).getByRole('button', { name: `Show all events on ${iso(day)}` }).click()
    await expect(app.getByRole('dialog')).toHaveCount(0)
    await expect(cell(app, day).locator('.chip')).toHaveCount(5)

    await app.locator('.cal-item', { hasText: 'Personal' }).locator('input').uncheck()
    await app.getByRole('button', { name: '+ New event' }).click()
    await expect(app.getByLabel('Title', { exact: true })).toBeFocused()
    await app.keyboard.type('Lunch')
    await app.getByLabel('Attendees', { exact: true }).fill('Bob <bob@example.test>')
    await app.getByLabel('Title', { exact: true }).press('Enter')
    await expect(app.getByRole('dialog')).toHaveCount(0)
    await expect(app.locator('.cal-item', { hasText: 'Personal' }).locator('input')).toBeChecked()
    await expect(app.locator('.chip', { hasText: 'Lunch' })).toBeVisible()
    const saved = Object.values(await dav.list(cal)).find((o) => o.includes('SUMMARY:Lunch'))!.replace(/\r?\n[ \t]/g, '')
    expect(saved).toMatch(/ATTENDEE[^\r\n]*CN=Bob[^\r\n]*:mailto:bob@example\.test/i)
  })

  test('imports an .ics with several events', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const d = (day: number) => ymd(new Date(now.getFullYear(), now.getMonth(), day))
    const file = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN',
      'BEGIN:VEVENT', 'UID:imp-a', 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:${d(11)}`, 'SUMMARY:Imported A', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:imp-b', 'DTSTAMP:20260101T000000Z', `DTSTART:${d(13)}T120000Z`, `DTEND:${d(13)}T130000Z`, 'SUMMARY:Imported B – ünïcode', 'END:VEVENT',
      'END:VCALENDAR', ''].join('\r\n')
    await openCalendar(app)
    await expect(app.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()
    await app.locator('input[type=file][accept*=".ics"]').setInputFiles({ name: 'events.ics', mimeType: 'text/calendar', buffer: Buffer.from(file, 'utf8') })
    await expect(app.getByTestId('toast')).toContainText('Imported 2 of 2')
    await expect(app.locator('.chip', { hasText: 'Imported A' })).toBeVisible()
    await expect(app.locator('.chip', { hasText: 'Imported B – ünïcode' })).toBeVisible()
    expect(Object.values(await dav.list(cal))).toHaveLength(2)
  })

  test('an account without CalDAV shows "not set up" instead of errors', async ({ page, request, baseURL, user, mailbox }) => {
    void mailbox
    for (const x of await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()) await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(x.email)}`, { headers: H })
    expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(user, { davUrl: '' }) })).status()).toBe(200)
    await page.goto('/')
    await openCalendar(page)
    await expect(page.getByTestId('dav-not-configured')).toContainText('Calendar is not set up')
  })

  test.describe('unreachable server', () => {
    test.use({ allowApiErrors: [['/api/calendar/calendars -> 502', /status of 502/], { scope: 'test' }] })
    test('shows a clear message, no crash, and Retry recovers once the URL is fixed', async ({ page, request, baseURL, user, mailbox }) => {
      void mailbox
      for (const x of await (await request.get(`${baseURL}/api/accounts`, { headers: H })).json()) await request.delete(`${baseURL}/api/accounts/${encodeURIComponent(x.email)}`, { headers: H })
      expect((await request.post(`${baseURL}/api/accounts`, { headers: H, data: accountBody(user, { davUrl: 'http://127.0.0.1:9/' }) })).status()).toBe(200)
      await new Dav(user).mkcalendar('personal', 'Personal')
      await page.goto('/')
      await openCalendar(page)
      const err = page.locator('.cal-err')
      await expect(err).toContainText('Cannot reach the CalDAV server 127.0.0.1:9')
      expect((await request.put(`${baseURL}/api/accounts/${encodeURIComponent(user)}`, { headers: H, data: { davUrl: accountBody(user).davUrl } })).status()).toBe(200)
      await err.getByRole('button', { name: 'Retry' }).click()
      await expect(err).toHaveCount(0)
      await expect(page.locator('.cal-item', { hasText: 'Personal' })).toBeVisible()
    })
  })

  test('Year shows all twelve months with the events in their day cells; a day creates, an event edits, the arrows change the year', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const y = calendarDate().getFullYear()
    const at = (m: number, dd: number) => new Date(y, m, dd)
    await dav.put(`${cal}spring.ics`, ics('yv-spring', [`DTSTART;VALUE=DATE:${ymd(at(3, 9))}`, `DTEND;VALUE=DATE:${ymd(at(3, 10))}`, 'SUMMARY:Spring fair']), 'text/calendar')
    await dav.put(`${cal}autumn.ics`, ics('yv-autumn', [`DTSTART;VALUE=DATE:${ymd(at(9, 21))}`, `DTEND;VALUE=DATE:${ymd(at(9, 22))}`, 'SUMMARY:Autumn trip']), 'text/calendar')
    await dav.put(`${cal}autumn2.ics`, ics('yv-autumn2', [`DTSTART;VALUE=DATE:${ymd(at(9, 21))}`, `DTEND;VALUE=DATE:${ymd(at(9, 22))}`, 'SUMMARY:Autumn dinner']), 'text/calendar')
    await openCalendar(app)
    await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Year' }).click()
    const year = app.getByTestId('year-view')
    await expect(app.getByTestId('cal-title')).toHaveText(String(y))
    await expect(year.locator('.year-month')).toHaveText(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    await expect(year.locator('.year-cell:not(.none)')).toHaveCount(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 366 : 365)
    await expect(year.locator(`[data-date="${iso(at(3, 9))}"] .year-ev`)).toHaveText('Spring fair')
    const busy = year.locator(`[data-date="${iso(at(9, 21))}"]`)
    await expect(busy.locator('.year-ev')).toHaveCount(1)
    await expect(busy.locator('.year-more')).toHaveText('+1')

    await year.locator(`[data-date="${iso(at(5, 3))}"]`).click()
    await expect(app.getByRole('heading', { name: 'New event' })).toBeVisible()
    await expect(app.getByLabel('Start', { exact: true })).toHaveValue(iso(at(5, 3)))
    await app.getByRole('dialog', { name: 'New event' }).getByRole('button', { name: 'Cancel' }).click()

    await year.locator(`[data-date="${iso(at(3, 9))}"] .year-ev`).click()
    await expect(app.getByRole('heading', { name: 'Edit event' })).toBeVisible()
    await expect(app.getByLabel('Title')).toHaveValue('Spring fair')
    await app.getByRole('dialog', { name: 'Edit event' }).getByRole('button', { name: 'Cancel' }).click()

    await app.getByRole('button', { name: 'Next year' }).click()
    await expect(app.getByTestId('cal-title')).toHaveText(String(y + 1))
    await expect(year.locator('.year-ev')).toHaveCount(0)
    await app.getByRole('button', { name: 'Previous year' }).click()
    await expect(year.locator(`[data-date="${iso(at(3, 9))}"] .year-ev`)).toBeVisible()
    await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click()
    await expect(app.locator('.grid')).toBeVisible()
    await expect(year).toHaveCount(0)
  })

  test('Year shows a multi-day all-day event as one box that spans its days, split at the month end, and a click on the box edits the event', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const y = calendarDate().getFullYear()
    const day = (m: number, dd: number) => new Date(y, m, dd)
    await dav.put(`${cal}trip.ics`, ics('yb-trip', [`DTSTART;VALUE=DATE:${ymd(day(2, 10))}`, `DTEND;VALUE=DATE:${ymd(day(2, 14))}`, 'SUMMARY:Alpine trip']), 'text/calendar')
    await dav.put(`${cal}holiday.ics`, ics('yb-holiday', [`DTSTART;VALUE=DATE:${ymd(day(6, 30))}`, `DTEND;VALUE=DATE:${ymd(day(7, 3))}`, 'SUMMARY:Summer break']), 'text/calendar')
    await dav.put(`${cal}single.ics`, ics('yb-single', [`DTSTART;VALUE=DATE:${ymd(day(2, 12))}`, `DTEND;VALUE=DATE:${ymd(day(2, 13))}`, 'SUMMARY:Dentist']), 'text/calendar')
    await dav.put(`${cal}one.ics`, ics('yb-one', [`DTSTART;VALUE=DATE:${ymd(day(4, 5))}`, `DTEND;VALUE=DATE:${ymd(day(4, 6))}`, 'SUMMARY:Single day']), 'text/calendar')
    await openCalendar(app)
    await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Year' }).click()
    const year = app.getByTestId('year-view')
    await expect(year.getByTestId('year-bar')).toHaveCount(3)

    const trip = year.getByTestId('year-bar').filter({ hasText: 'Alpine trip' })
    await expect(trip).toHaveCount(1)
    const cellHeight = await year.locator(`[data-date="${iso(day(2, 10))}"]`).evaluate((el) => el.getBoundingClientRect().height)
    const box = (await trip.boundingBox())!
    expect(box.height).toBeGreaterThan(4 * cellHeight - 6)
    expect(box.height).toBeLessThan(4 * cellHeight + 6)
    const first = (await year.locator(`[data-date="${iso(day(2, 10))}"]`).boundingBox())!
    const last = (await year.locator(`[data-date="${iso(day(2, 13))}"]`).boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(first.y - 2)
    expect(box.y + box.height).toBeLessThanOrEqual(last.y + last.height + 2)
    for (const d of [10, 11, 12, 13]) await expect(year.locator(`[data-date="${iso(day(2, d))}"] .year-ev`).filter({ hasText: 'Alpine trip' })).toHaveCount(0)

    await expect(year.getByTestId('year-bar').filter({ hasText: 'Summer break' })).toHaveCount(2)
    await expect(year.locator(`[data-date="${iso(day(2, 12))}"] .year-more`)).toHaveText('+1')
    await expect(year.locator(`[data-date="${iso(day(4, 5))}"] .year-ev`)).toHaveText('Single day')

    await trip.click()
    await expect(app.getByRole('heading', { name: 'Edit event' })).toBeVisible()
    await expect(app.getByLabel('Title')).toHaveValue('Alpine trip')
  })
})

function berlinOffsetMin(day: Date): number {
  const probe = new Date(Date.UTC(day.getFullYear(), day.getMonth(), day.getDate(), 12))
  const berlin = new Date(probe.toLocaleString('en-US', { timeZone: 'Europe/Berlin' }))
  const utc = new Date(probe.toLocaleString('en-US', { timeZone: 'UTC' }))
  return Math.round((berlin.getTime() - utc.getTime()) / 60_000)
}

test('RDATE without RRULE shows both hours and warns before deleting the entire series from the editor or context menu', async ({ app, user }) => {
  await app.clock.setFixedTime(new Date('2027-02-10T11:00:00Z'))
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('extra-hours', 'Extra hours')
  const href = calendar + 'hours.ics'
  await dav.put(href, ics('hours', [
    'DTSTART;TZID=Europe/Berlin:20270210T090000', 'DTEND;TZID=Europe/Berlin:20270210T093000',
    'RDATE;TZID=Europe/Berlin:20270210T170000', 'SUMMARY:Shared hours',
  ]), 'text/calendar')
  const before = await dav.list(calendar)
  await app.reload()
  await openCalendar(app)
  await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click()
  const hours = app.locator('.cell[data-date="2027-02-10"] .chip', { hasText: 'Shared hours' })
  const morning = hours.filter({ hasText: '09:00' })
  const evening = hours.filter({ hasText: '17:00' })
  const confirm = async (click: () => Promise<void>, accept: boolean) => {
    const prompt = app.waitForEvent('dialog')
    const action = click()
    const question = await prompt
    const text = question.message()
    if (accept) await question.accept()
    else await question.dismiss()
    await action
    expect(text).toBe('Delete this event and all its repetitions?')
  }
  await expect(morning).toBeVisible()
  await confirm(() => morning.click({ button: 'right' }), false)
  expect(await dav.list(calendar)).toEqual(before)
  await expect(evening).toBeVisible()
  await evening.click()
  const dialog = app.getByRole('dialog', { name: 'Edit event' })
  await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Delete this date' })).toHaveCount(0)
  await expect(dialog.getByRole('radio', { name: 'This date only' })).toHaveCount(0)
  const remove = dialog.getByRole('button', { name: 'Delete all dates' })
  await confirm(() => remove.click(), false)
  expect(await dav.list(calendar)).toEqual(before)
  await confirm(() => remove.click(), true)
  await expect(hours).toHaveCount(0)
  await expect.poll(() => dav.list(calendar)).toEqual({})
})

test.describe('Concurrent calendar deletion', () => {
  test.use({ allowApiErrors: [[/^DELETE \/api\/calendar\/event\?[^ ]+ -> 409 /, /status of 409/], { scope: 'test' }] })

  test('a stale single event cannot delete a series added by another client', async ({ app, user }) => {
    await app.clock.setFixedTime(new Date('2027-02-10T11:00:00Z'))
    const dav = new Dav(user)
    const calendar = await dav.mkcalendar('shared', 'Shared')
    const href = calendar + 'meeting.ics'
    const times = ['DTSTART;TZID=Europe/Berlin:20270210T090000', 'DTEND;TZID=Europe/Berlin:20270210T093000']
    await dav.put(href, ics('meeting', [...times, 'SUMMARY:Original meeting']), 'text/calendar')
    await app.reload()
    await openCalendar(app)
    await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click()
    const chips = app.locator('.cell[data-date="2027-02-10"] .chip')
    await chips.filter({ hasText: 'Original meeting' }).click()
    const dialog = app.getByRole('dialog', { name: 'Edit event' })
    await expect(dialog.getByLabel('Title')).toHaveValue('Original meeting')
    await dav.put(href, ics('meeting', [...times, 'RDATE;TZID=Europe/Berlin:20270210T170000', 'SUMMARY:External series']), 'text/calendar')
    const changed = await dav.list(calendar)
    const response = app.waitForResponse((r) => r.request().method() === 'DELETE' && new URL(r.url()).pathname === '/api/calendar/event')
    app.once('dialog', (prompt) => prompt.accept())
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    expect((await response).status()).toBe(409)
    await expect(app.getByText('It was changed elsewhere meanwhile. Open it again.', { exact: true })).toBeVisible()
    expect(await dav.list(calendar)).toEqual(changed)
    await app.reload()
    await openCalendar(app)
    await expect(chips.filter({ hasText: 'External series' })).toHaveCount(2)
  })
})

test.describe('Concurrent calendar update', () => {
  test.use({ allowApiErrors: [[/^PUT \/api\/calendar\/event -> 409 /, /status of 409/], { scope: 'test' }] })

  test('editing a stale override preserves another client’s excluded date', async ({ app, user }) => {
    const dav = new Dav(user)
    const cal = await dav.mkcalendar('personal', 'Personal')
    const now = calendarDate()
    const d = (day: number) => ymd(new Date(now.getFullYear(), now.getMonth(), day))
    const at = (day: number, time: string) => `;TZID=Europe/Berlin:${d(day)}T${time}`
    await dav.put(`${cal}s.ics`, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN',
      'BEGIN:VEVENT', 'UID:s', 'DTSTAMP:20260101T000000Z', `DTSTART${at(5, '090000')}`, `DTEND${at(5, '093000')}`, 'RRULE:FREQ=DAILY;COUNT=5', `EXDATE${at(6, '090000')}`, 'SUMMARY:Daily', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:s', 'DTSTAMP:20260101T000000Z', `RECURRENCE-ID${at(7, '090000')}`, `DTSTART${at(7, '140000')}`, `DTEND${at(7, '150000')}`, 'SUMMARY:Special', 'END:VEVENT',
      'END:VCALENDAR', ''].join('\r\n'), 'text/calendar')
    await app.reload()
    await openCalendar(app)
    const onDay = (day: number) => cell(app, new Date(now.getFullYear(), now.getMonth(), day))

    await onDay(7).locator('.chip', { hasText: 'Special' }).click()
    await expect(app.getByText('your edits apply to this date only')).toBeVisible()
    await app.getByLabel('Title', { exact: true }).fill('Special, renamed')
    const href = cal + 's.ics'
    const original = Object.values(await dav.list(cal))[0]
    const edited = original.replace('SUMMARY:Daily', 'EXDATE' + at(8, '090000') + '\r\nSUMMARY:Daily')
    expect(edited).not.toEqual(original)
    await dav.put(href, edited, 'text/calendar')
    const before = await dav.list(cal)
    const result = app.waitForResponse((r) => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/calendar/event')
    await app.getByLabel('Title', { exact: true }).press('Enter')
    expect((await result).status()).toBe(409)
    await expect(app.getByText('The event was changed elsewhere meanwhile. Open it again.', { exact: true })).toBeVisible()
    expect(await dav.list(cal)).toEqual(before)
  })
})
