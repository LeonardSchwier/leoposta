import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import { openPreferences } from './helpers-actions'
import { offlineStatus } from './helpers-offline'
import contract from '../../docs/contracts/dav-offline.json' with { type: 'json' }

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const CHANGED = 'It was changed on the server meanwhile. Your edit was saved as a separate copy.'
const davCmd = (cmd: 'stop-dav' | 'start-dav') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })

test.use({ timezoneId: calendarZone })

test('Offline contacts and tasks update in place while a concurrent calendar edit keeps both versions', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  const { contact, event, task, extra } = contract
  const dav = new Dav(user)
  const book = await dav.mkaddressbook(contact.slug, contact.display)
  const calendar = await dav.mkcalendar(event.slug, event.display)
  const list = await dav.mkcalendar(task.slug, task.display, 'VTODO')
  const date = calendarDate()
  date.setDate(12)
  const eventData = (title: string) => ics(event.uid, [
    `DTSTART:${ymd(date)}T080000Z`, `DTEND:${ymd(date)}T083000Z`, `SUMMARY:${title}`, extra,
  ])
  await dav.put(book + contact.file, [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:' + contact.uid, 'FN:' + contact.title, 'EMAIL:' + contact.email,
    'NOTE:' + contact.notes, extra, 'END:VCARD', '',
  ].join('\r\n'), 'text/vcard')
  await dav.put(list + task.file, [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//e2e//EN', 'BEGIN:VTODO', 'UID:' + task.uid,
    'DTSTAMP:20260101T000000Z', 'SUMMARY:' + task.title, 'DESCRIPTION:' + task.notes,
    'STATUS:NEEDS-ACTION', extra, 'END:VTODO', 'END:VCALENDAR', '',
  ].join('\r\n'), 'text/calendar')
  await dav.put(calendar + event.file, eventData(event.title), 'text/calendar')

  const status = () => offlineStatus(request, baseURL!, user)
  const sync = async () => {
    const response = await request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
    expect(response.status()).toBe(202)
  }
  await sync()
  await expect.poll(async () => (await status()).dav, { timeout: 30_000 }).toMatchObject({
    state: 'idle', events: 1, contacts: 1, failed: [], error: '',
  })
  const { usage } = await status()
  expect(usage.dav).toBeGreaterThan(0)
  expect(usage.total).toBe(usage.mail + usage.index + usage.dav)
  await openPreferences(app, 'Offline')
  expect(usage.dav).toBeLessThan(1024 * 1024)
  const size = usage.dav < 1024 ? `${usage.dav} B` : `${(usage.dav / 1024).toFixed(1)} KB`
  await expect(app.getByTestId('offline-used')).toContainText('calendars and contacts ' + size)
  await app.getByRole('button', { name: 'Close preferences' }).click()

  const offline = app.getByText('Offline — showing the copy on this computer', { exact: true })
  const sidebar = app.locator('.sidebar')
  const chip = app.locator(`.cell[data-date="${date.getFullYear()}-${ymd(date).slice(4, 6)}-12"] .chip`)
  const contactEditor = app.getByRole('dialog', { name: 'Edit contact' })
  const taskEditor = app.getByRole('dialog', { name: 'Task' })
  davCmd('stop-dav')
  try {
    await app.reload()
    await sidebar.getByRole('button', { name: /Calendar/ }).click()
    await expect(offline).toBeVisible()
    await chip.filter({ hasText: event.title }).click()
    await app.getByLabel('Title').fill(event.edited)
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(chip.filter({ hasText: event.edited })).toBeVisible()
    await expect(app.getByText(SAVED).last()).toBeVisible()

    await sidebar.getByRole('button', { name: /Contacts/ }).click()
    await app.locator('.c-item', { hasText: contact.display }).click()
    await expect(offline).toBeVisible()
    await app.getByRole('button', { name: 'Edit contact ' + contact.title }).click()
    await expect(contactEditor.getByLabel('Notes')).toHaveValue(contact.notes)
    await contactEditor.getByLabel('Name').fill(contact.edited)
    await contactEditor.getByLabel('Notes').fill(contact.newNotes)
    await contactEditor.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.getByRole('button', { name: 'Edit contact ' + contact.edited })).toBeVisible()

    await sidebar.getByRole('button', { name: /Tasks/ }).click()
    await expect(offline).toBeVisible()
    await app.getByRole('button', { name: task.title, exact: true }).click()
    await expect(taskEditor.getByLabel('Notes')).toHaveValue(task.notes)
    await taskEditor.getByLabel('Title').fill(task.edited)
    await taskEditor.getByLabel('Notes').fill(task.newNotes)
    await taskEditor.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(app.getByRole('button', { name: task.edited, exact: true })).toBeVisible()

    await app.reload()
    await sidebar.getByRole('button', { name: /Tasks/ }).click()
    await app.getByRole('button', { name: task.edited, exact: true }).click()
    await expect(taskEditor.getByLabel('Notes')).toHaveValue(task.newNotes)
    await taskEditor.getByRole('button', { name: 'Cancel' }).click()
    await sidebar.getByRole('button', { name: /Contacts/ }).click()
    await app.getByRole('button', { name: 'Edit contact ' + contact.edited }).click()
    await expect(contactEditor.getByLabel('Notes')).toHaveValue(contact.newNotes)
    await contactEditor.getByRole('button', { name: 'Cancel' }).click()
    await sidebar.getByRole('button', { name: /Calendar/ }).click()
    await expect(chip.filter({ hasText: event.edited })).toBeVisible()
    await openPreferences(app, 'Offline')
    await expect(app.getByTestId('offline-pending')).toHaveText('3 changes')
    expect((await status()).changes).toMatchObject({ pending: 3, failed: 0 })
  } finally {
    davCmd('start-dav')
  }

  await dav.put(calendar + event.file, eventData(event.remote), 'text/calendar')
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 1 })
  expect((await status()).changes.failedList).toMatchObject([{ kind: 'dav-put', error: CHANGED }])
  await expect(app.getByTestId('offline-failed')).toContainText(CHANGED)

  const lines = (raw: string) => raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)
  const cards = await dav.list(book)
  expect(Object.keys(cards)).toEqual([book + contact.file])
  const card = lines(cards[book + contact.file])
  expect(card).toEqual(expect.arrayContaining([
    'UID:' + contact.uid, 'FN:' + contact.edited, 'NOTE:' + contact.newNotes.replaceAll(',', '\\,'), extra,
  ]))
  expect(card.some(line => line.startsWith('EMAIL') && line.endsWith(':' + contact.email))).toBe(true)
  const tasks = await dav.list(list)
  expect(Object.keys(tasks)).toEqual([list + task.file])
  expect(lines(tasks[list + task.file])).toEqual(expect.arrayContaining([
    'BEGIN:VTODO', 'UID:' + task.uid, 'SUMMARY:' + task.edited, 'DESCRIPTION:' + task.newNotes, 'STATUS:NEEDS-ACTION', extra,
  ]))
  const events = await dav.list(calendar)
  const original = calendar + event.file
  expect(Object.keys(events)).toHaveLength(2)
  const [copy] = Object.keys(events).filter(path => path !== original)
  for (const [path, title] of [[original, event.remote], [copy, event.edited]]) {
    const record = lines(events[path])
    expect(record).toEqual(expect.arrayContaining([
      'BEGIN:VEVENT', 'SUMMARY:' + title, `DTSTART:${ymd(date)}T080000Z`, `DTEND:${ymd(date)}T083000Z`, extra,
    ]))
    const ids = record.filter(line => line.startsWith('UID:'))
    expect(ids).toHaveLength(1)
    if (path === original) expect(ids[0]).toBe('UID:' + event.uid)
    else expect(ids[0]).toMatch(new RegExp('^UID:' + event.uid + '-offline-.+'))
  }
})
