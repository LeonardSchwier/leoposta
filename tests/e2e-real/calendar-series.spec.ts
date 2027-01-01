import { test, expect } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import contract from '../../docs/contracts/calendar-series.json' with { type: 'json' }

test.use({ timezoneId: calendarZone })

function components(raw: string, count: number) {
  const lines = raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const begins = lines.flatMap((line, i) => line === 'BEGIN:VEVENT' ? [i] : [])
  const ends = lines.flatMap((line, i) => line === 'END:VEVENT' ? [i] : [])
  expect(begins).toHaveLength(count)
  expect(ends).toHaveLength(count)
  return begins.map((begin, i) => {
    expect(ends[i]).toBeGreaterThan(begin)
    const body = lines.slice(begin + 1, ends[i])
    return body.filter(line => /^(UID|SUMMARY|DTSTART|DTEND|RRULE|EXDATE|RECURRENCE-ID|CATEGORIES|RDATE|EXRULE|DURATION)[:;]/i.test(line)).sort()
  })
}

test('All dates moves two series, keeps an excluded date and a rescheduled meeting, and deletes only the confirmed series', async ({ app, user }) => {
  const { master, changed, override, simple, control } = contract
  const month = ymd(calendarDate(new Date(await app.evaluate(() => Date.now())))).slice(0, 6)
  const local = (value: string) => value.replace(contract.month, month)
  const day = (value: string) => value.replaceAll('-', '').slice(6, 8)
  const time = (stamp: string) => stamp.slice(9, 11) + ':' + stamp.slice(11, 13)
  const fields = (item: { title: string, start: string, end: string }) =>
    ['SUMMARY:' + item.title, 'DTSTART:' + local(item.start), 'DTEND:' + local(item.end), 'CATEGORIES:Retained']
  const series = (item: typeof master | typeof simple) =>
    [...fields(item), 'RRULE:' + item.rule, 'EXDATE:' + local(item.excluded)]
  const exception = (id: string) => ['RECURRENCE-ID:' + local(id), ...fields(override)]
  const dav = new Dav(user)
  const folder = await dav.mkcalendar(contract.slug, contract.display)
  const whole = folder + master.uid + '.ics'
  const short = folder + simple.uid + '.ics'
  const other = folder + control.uid + '.ics'
  const detached = ['END:VEVENT', 'BEGIN:VEVENT', 'UID:' + master.uid, 'DTSTAMP:20260101T000000Z', ...exception(override.recurrenceId)]
  await dav.put(whole, ics(master.uid, [...series(master), ...detached]), 'text/calendar')
  await dav.put(short, ics(simple.uid, series(simple)), 'text/calendar')
  await dav.put(other, ics(control.uid, fields(control)), 'text/calendar')
  const original = await dav.list(folder)
  expect(Object.keys(original).sort()).toEqual([whole, short, other].sort())

  const open = async () => {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await app.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Month' }).click()
    await expect(app.locator('.chip', { hasText: control.title })).toBeVisible()
  }
  const chips = (date: string) => app.locator(`.cell[data-date="${month.slice(0, 4)}-${month.slice(4)}-${date}"] .chip`)
  const checkDate = async (date: string, title: string, start: string) => {
    await expect(chips(date)).toHaveCount(1)
    await expect(chips(date)).toHaveAttribute('title', title)
    await expect(chips(date).locator('.chip-time')).toHaveText(time(start))
  }
  const editor = app.getByRole('dialog', { name: 'Edit event' })
  const edit = async (item: typeof master | typeof simple, start: string, end: string, title: string) => {
    const focus = day(item.focus)
    await checkDate(focus, item.title, item.start)
    await chips(focus).click()
    await editor.getByRole('radio', { name: 'All dates' }).check()
    await expect(editor.getByRole('radio', { name: 'All dates' })).toBeChecked()
    await editor.getByLabel('Title', { exact: true }).fill(title)
    await editor.getByLabel('Start time').fill(time(start))
    await editor.getByLabel('End time').fill(time(end))
    await editor.getByRole('button', { name: 'Save changes' }).click()
    await expect(editor).toHaveCount(0)
    await checkDate(focus, title, start)
  }
  await open()
  await edit(simple, simple.nextStart, simple.nextEnd, simple.title)
  const afterSimple = await dav.list(folder)
  expect(afterSimple[whole]).toBe(original[whole])
  expect(afterSimple[other]).toBe(original[other])
  const updatedSimple = { ...simple, start: simple.nextStart, end: simple.nextEnd, excluded: simple.nextExcluded }
  expect(components(afterSimple[short], 1)).toEqual([['UID:' + simple.uid, ...series(updatedSimple)].sort()])
  await edit(master, changed.start, changed.end, master.renamed)
  await open()
  const checkRemaining = async () => {
    await checkDate('12', simple.title, simple.nextStart)
    await expect(chips('13')).toHaveCount(0)
    await checkDate('14', simple.title, simple.nextStart)
    await checkDate(day(control.start), control.title, control.start)
  }
  await checkRemaining()
  for (const date of ['05', '08', '09']) await checkDate(date, master.renamed, changed.start)
  await expect(chips(day(changed.excluded))).toHaveCount(0)
  await checkDate(day(override.start), override.title, override.start)
  const revised = await dav.list(folder)
  expect(Object.keys(revised).sort()).toEqual(Object.keys(original).sort())
  expect(revised[short]).toBe(afterSimple[short])
  expect(revised[other]).toBe(original[other])
  const events = components(revised[whole], 2)
  const isOverride = (lines: string[]) => lines.some(line => line.startsWith('RECURRENCE-ID:'))
  const identity = 'UID:' + master.uid
  expect(events.filter(lines => !isOverride(lines))).toEqual([
    [identity, ...series({ ...master, ...changed, title: master.renamed })].sort()
  ])
  expect(events.filter(isOverride)).toEqual([[identity, ...exception(changed.recurrenceId)].sort()])

  const remove = async (accept: boolean) => {
    const question = app.waitForEvent('dialog')
    const action = editor.getByRole('button', { name: 'Delete all dates' }).click()
    const prompt = await question
    const text = prompt.message()
    if (accept) await prompt.accept()
    else await prompt.dismiss()
    await action
    expect(text).toBe('Delete this event and all its repetitions?')
  }
  await chips(day(master.focus)).click()
  await remove(false)
  await expect(editor).toBeVisible()
  expect(await dav.list(folder)).toEqual(revised)
  await remove(true)
  await expect(editor).toHaveCount(0)
  await expect.poll(() => dav.list(folder)).toEqual({ [short]: revised[short], [other]: original[other] })
  expect((await dav.req('GET', whole)).status).toBe(404)
  await open()
  await checkRemaining()
  for (const date of ['05', '06', '07', '08', '09']) await expect(chips(date)).toHaveCount(0)
})
