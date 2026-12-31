import type { Locator, Page } from '@playwright/test'
import { test, expect } from './fixtures'
import { calendarZone } from './calendar-day'
import { Dav, ics } from './dav'
import contract from '../../docs/contracts/calendar-views.json' with { type: 'json' }

test.use({ timezoneId: calendarZone })

const { events, focus, days, create, move, resize } = contract
const titleOf = (uid: string) => events.find(entry => entry.uid === uid)!.title
const clock = (minutes: number) => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
const lines = (raw: string) => raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)

function singleEvent(raw: string) {
  const document = lines(raw)
  expect(document.filter(line => line === 'BEGIN:VEVENT')).toHaveLength(1)
  expect(document.filter(line => line === 'END:VEVENT')).toHaveLength(1)
  const start = document.indexOf('BEGIN:VEVENT')
  const end = document.indexOf('END:VEVENT')
  expect(end).toBeGreaterThan(start)
  return document.slice(start + 1, end)
}

const times = (raw: string) => singleEvent(raw).filter(line => /^DT(?:START|END)[;:]/.test(line)).sort()
const zones = (raw: string) => lines(raw).filter(line => line.startsWith('TZID:')).sort()

async function drag(page: Page, handle: Locator, minutes: number, hour: number) {
  await handle.scrollIntoViewIfNeeded()
  const box = (await handle.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + Math.min(box.height / 2, 8)
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    await page.mouse.move(x, y + minutes * hour / 60, { steps: 6 })
    await expect(page.getByTestId('drag-ghost')).toBeVisible()
  } finally {
    await page.mouse.up()
  }
}

test('Month, week, day, agenda and year show the shared calendar and an empty hour creates an event before moving and resizing another on Radicale', async ({ app, user }) => {
  await app.clock.setFixedTime(new Date(contract.instant))
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar(contract.slug, contract.display)
  const path = (uid: string) => calendar + uid + '.ics'
  for (const event of events) {
    const kind = event.start.length === 8 ? 'VALUE=DATE' : 'TZID=' + calendarZone
    await dav.put(path(event.uid), ics(event.uid, [
      'SUMMARY:' + event.title, `DTSTART;${kind}:${event.start}`, `DTEND;${kind}:${event.end}`, 'CATEGORIES:Retained',
    ]), 'text/calendar')
  }
  const original = await dav.list(calendar)
  expect(Object.keys(original).sort()).toEqual(events.map(event => path(event.uid)).sort())
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const views = app.getByRole('group', { name: 'View' })
  const choose = (name: string) => views.getByRole('button', { name, exact: true }).click()
  await choose('Month')
  const month = app.locator('.grid .cell[data-date]')
  await expect(month).toHaveCount(42)
  await expect(month.first()).toHaveAttribute('data-date', contract.monthStart)
  await expect(month.last()).toHaveAttribute('data-date', contract.monthEnd)
  for (const day of days.slice(0, 5)) {
    const chips = app.locator(`.cell[data-date="${day.date}"] .chip`)
    await expect(chips).toHaveCount(day.uids.length)
    for (const uid of day.uids) await expect(chips.filter({ hasText: titleOf(uid) })).toBeVisible()
  }

  await choose('Year')
  const year = app.getByTestId('year-view')
  await expect(year.locator('.year-cell[data-date]')).toHaveCount(365)
  await expect(year.getByTestId('year-bar').filter({ hasText: titleOf('trip') })).toHaveCount(1)
  await expect(year.getByTestId('year-bar').filter({ hasText: titleOf('visit') })).toHaveCount(2)
  await expect(year.locator(`[data-date="${contract.agendaLast}"] .year-ev`)).toHaveText(titleOf('last'))

  await choose('Agenda')
  const agenda = app.getByTestId('agenda-view')
  await expect(agenda.locator('section')).toHaveCount(days.length)
  for (const [index, day] of days.entries()) {
    const section = agenda.locator('section').nth(index)
    await expect(section).toHaveAttribute('data-date', day.date)
    await expect(section.locator('.what')).toHaveText(day.uids.map(titleOf))
  }
  await expect(agenda.getByText(titleOf('outside'), { exact: true })).toHaveCount(0)

  await choose('Week')
  const cells = app.locator('.grid.week .cell')
  const cell = (date: string) => app.locator(`.grid.week .cell[data-date="${date}"]`)
  await expect(cells).toHaveCount(7)
  await expect(cells.first()).toHaveAttribute('data-date', contract.weekStart)
  await expect(cell(days[1].date).locator('.chip.timed')).toContainText('23:00')
  await expect(cell(days[1].date).locator('.chip.timed')).toContainText(titleOf('briefing'))
  await expect(cell(days[2].date).locator('.chip.timed')).toHaveCount(0)
  await expect(cell(days[2].date).locator('.all-day .chip')).toHaveText(titleOf('trip'))

  await choose('Day')
  await expect(cells).toHaveCount(1)
  const day = cell(focus)
  const planning = day.locator('.chip.timed', { hasText: titleOf(move.uid) })
  const call = day.locator('.chip.timed', { hasText: titleOf('call') })
  await expect(day.locator('.all-day .chip')).toHaveText(titleOf('trip'))
  await expect(planning).toContainText('09:00')
  await expect(call).toContainText('10:00')
  await expect.poll(async () => {
    const [a, b] = await Promise.all([planning.boundingBox(), call.boundingBox()])
    return a && b && a.y < b.y && a.y + a.height > b.y && a.x + a.width <= b.x + 1
  }).toBe(true)

  const timeline = day.locator('.timeline')
  const hour = await timeline.evaluate(element => element.getBoundingClientRect().height / 24)
  await timeline.click({ position: { x: 20, y: create.hour * hour + 10 } })
  const start = create.hour * 60
  const end = start + create.duration
  await expect(app.getByLabel('Start time')).toHaveValue(clock(start))
  await expect(app.getByLabel('End time')).toHaveValue(clock(end))
  await app.getByLabel('Title', { exact: true }).fill(create.title)
  await app.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(day.locator('.chip', { hasText: create.title })).toContainText(clock(start))
  const created = await dav.list(calendar)
  const added = Object.keys(created).filter(href => !(href in original))
  expect(added).toHaveLength(1)
  const utc = (minutes: number) => focus.replaceAll('-', '') + 'T' + clock(minutes - 60).replace(':', '') + '00Z'
  expect(singleEvent(created[added[0]])).toContain('SUMMARY:' + create.title)
  expect(times(created[added[0]])).toEqual(['DTSTART:' + utc(start), 'DTEND:' + utc(end)].sort())
  for (const [href, raw] of Object.entries(original)) expect(created[href]).toBe(raw)

  const edited = path(move.uid)
  const source = events.find(event => event.uid === move.uid)!
  const zoned = (field: string, value: string) => field + ';TZID=' + calendarZone + ':' + value
  expect(times(original[edited])).toEqual([zoned('DTSTART', source.start), zoned('DTEND', source.end)].sort())
  for (const change of [move, resize]) {
    const moving = change === move
    await drag(app, moving ? planning : planning.locator('.resize'), change.minutes, hour)
    const expected = [zoned('DTSTART', change.start), zoned('DTEND', change.end)].sort()
    await expect.poll(async () => times((await dav.list(calendar))[edited])).toEqual(expected)
    await expect(planning).toContainText(change.start.slice(9, 11) + ':' + change.start.slice(11, 13))
    await expect.poll(async () => Math.round((await planning.boundingBox())!.height)).toBe(
      Math.round((90 + (moving ? 0 : resize.minutes)) * hour / 60 - 1))
    const after = await dav.list(calendar)
    expect(Object.keys(after).sort()).toEqual(Object.keys(created).sort())
    expect(times(after[edited])).toEqual(expected)
    expect(zones(after[edited])).toEqual(zones(original[edited]))
    const event = singleEvent(after[edited])
    expect(event.filter(line => line.startsWith('UID:'))).toEqual(['UID:' + change.uid])
    expect(event).toEqual(expect.arrayContaining(['SUMMARY:' + titleOf(change.uid), 'CATEGORIES:Retained']))
    for (const [href, raw] of Object.entries(created)) if (href !== edited) expect(after[href]).toBe(raw)
  }
})
