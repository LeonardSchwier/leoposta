import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import type { APIRequestContext, Page, Request } from '@playwright/test'
import { test, expect, TOKEN } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import { openPreferences } from './helpers-actions'
import { offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const CHANGED = 'It was changed on the server meanwhile. Your edit was saved as a separate copy.'
const davCmd = (cmd: 'stop-dav' | 'start-dav') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
const unfold = (objects: Record<string, string>) => Object.entries(objects).map(([href, text]) => ({ href, text: text.replace(/\r?\n[ \t]/g, '') }))
const uidOf = (text: string) => /^UID:(.*?)\r?$/m.exec(text)![1]
const objectName = (uid: string, ext: string) => `${encodeURIComponent(uid)}${ext}`

test.use({ timezoneId: calendarZone, allowApiErrors: [/api\/idle/] })

async function copiedDavFixtures(request: APIRequestContext, base: string, user: string, want: { calendars: number, books: number, events: number }) {
  const started = await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  expect(started.status()).toBe(202)
  await expect.poll(async () => (await offlineStatus(request, base, user)).dav, { timeout: 30_000 }).toMatchObject({
    state: 'idle', ...want, contacts: 0, failed: [], error: '',
  })
}

async function sent(app: Page, path: string, action: () => Promise<void>): Promise<Record<string, string>> {
  const request = app.waitForRequest((r: Request) => r.method() === 'PUT' && new URL(r.url()).pathname === path)
  await action()
  return (await request).postDataJSON() as Record<string, string>
}

test('a create replayed onto an object that is already there is done when it is ours, and keeps ours when it is not', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const d = new Dav(user)
  const cal = await d.mkcalendar('personal', 'Personal')
  const tasks = await d.mkcalendar('chores', 'Chores', 'VTODO')
  const book = await d.mkaddressbook('people', 'People')
  const day = calendarDate(); day.setDate(14)
  const cell = app.locator(`.cell[data-date="${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-14"]`)
  await copiedDavFixtures(request, base, user, { calendars: 1, books: 1, events: 0 })

  const events: Record<string, Record<string, string>> = {}
  let task: Record<string, string>
  let contact: Record<string, string>
  davCmd('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    for (const title of ['Lost answer', 'Name taken']) {
      await app.getByRole('button', { name: /^New event on \d{4}-\d{2}-14$/ }).click()
      await app.getByLabel('Title').fill(title)
      events[title] = await sent(app, '/api/calendar/event', () => app.getByRole('button', { name: 'Create', exact: true }).click())
      await expect(cell.locator('.chip', { hasText: title })).toBeVisible()
    }
    await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
    await app.getByLabel('New task').fill('Water plants')
    task = await sent(app, '/api/tasks/item', () => app.getByRole('button', { name: 'Add', exact: true }).click())
    await expect(app.getByRole('button', { name: /^Water plants/ })).toBeVisible()
    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await app.getByRole('button', { name: '+ New contact' }).click()
    await app.getByLabel('Name').fill('Zoë Offline')
    await app.getByLabel('Email').fill('zoe@example.test')
    contact = await sent(app, '/api/contact', () => app.getByRole('button', { name: 'Create', exact: true }).click())
    await expect(app.locator('.row .nm', { hasText: 'Zoë Offline' })).toBeVisible()
    await expect(app.getByText(SAVED).last()).toBeVisible()
    expect((await offlineStatus(request, base, user)).changes.pending).toBe(4)
  } finally {
    davCmd('start-dav')
  }

  const takenName = objectName(events['Name taken'].uid, '.ics')
  await d.put(`${cal}${objectName(events['Lost answer'].uid, '.ics')}`, events['Lost answer'].ics, 'text/calendar')
  await d.put(`${cal}${takenName}`, ics('somebody-else', [`DTSTART:${ymd(day)}T150000Z`, 'SUMMARY:Somebody else']), 'text/calendar')
  await d.put(`${tasks}${objectName(task.uid, '.ics')}`, task.ics.replace('SUMMARY:Water plants', 'SUMMARY:Feed the cat'), 'text/calendar')
  await d.put(`${book}${objectName(uidOf(contact.vcf), '.vcf')}`, contact.vcf, 'text/vcard')

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 1 })
  expect((await offlineStatus(request, base, user)).changes.failedList.map((f) => [f.kind, f.error])).toEqual([['dav-put', CHANGED]])

  const stored = unfold(await d.list(cal))
  expect(stored.map((o) => /SUMMARY:(.*?)\r?$/m.exec(o.text)![1]).sort()).toEqual(['Lost answer', 'Name taken', 'Somebody else'])
  expect(stored.find((o) => o.text.includes('SUMMARY:Somebody else'))!.href).toContain(takenName)
  expect(stored.find((o) => o.text.includes('SUMMARY:Name taken'))!.href).toContain(`uid-${createHash('sha256').update(events['Name taken'].uid).digest('hex').slice(0, 32)}.ics`)

  const todos = unfold(await d.list(tasks))
  expect(todos.map((o) => /SUMMARY:(.*?)\r?$/m.exec(o.text)![1]).sort()).toEqual(['Feed the cat', 'Water plants'])
  expect(uidOf(todos.find((o) => o.text.includes('SUMMARY:Water plants'))!.text)).toContain(`${task.uid}-offline-`)

  const cards = unfold(await d.list(book))
  expect(cards.map((o) => /FN:(.*?)\r?$/m.exec(o.text)![1])).toEqual(['Zoë Offline'])
})

test('with the server stopped, an account without an address book or task list says so and shows no error', async ({ app, request, baseURL, user }) => {
  const d = new Dav(user)
  await d.mkcalendar('personal', 'Personal')
  await copiedDavFixtures(request, baseURL!, user, { calendars: 1, books: 0, events: 0 })
  davCmd('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await expect(app.getByText('No address books found on the server.')).toBeVisible()
    await expect(app.locator('.c-err')).toHaveCount(0)
    await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
    await expect(app.getByText('No task list on the server yet. Create one on the left.')).toBeVisible()
    await expect(app.getByRole('alert')).toHaveCount(0)
  } finally {
    davCmd('start-dav')
  }
})

test('after a lost answer a later edit updates the contact in place, and a move never drops what was removed on the way', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const d = new Dav(user)
  const home = await d.mkcalendar('personal', 'Personal')
  const work = await d.mkcalendar('work', 'Work')
  const book = await d.mkaddressbook('people', 'People')
  const day = calendarDate(); day.setDate(14)
  await copiedDavFixtures(request, base, user, { calendars: 2, books: 1, events: 0 })
  await d.put(`${home}move.ics`, ics('move-1', [`DTSTART;VALUE=DATE:${ymd(day)}`, 'SUMMARY:Moving', 'LOCATION:Old room']), 'text/calendar')
  await copiedDavFixtures(request, base, user, { calendars: 2, books: 1, events: 1 })

  let first: Record<string, string>
  let moved: Record<string, string>
  davCmd('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await app.getByRole('button', { name: '+ New contact' }).click()
    await app.getByLabel('Name').fill('Max Beispiel')
    await app.getByLabel('Email').fill('max@example.test')
    first = await sent(app, '/api/contact', () => app.getByRole('button', { name: 'Create', exact: true }).click())
    await app.getByRole('button', { name: 'Edit contact Max Beispiel' }).click()
    await app.getByLabel('Name').fill('Max Umbenannt')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Max Umbenannt' })).toBeVisible()

    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await app.locator('.chip', { hasText: 'Moving' }).click()
    await app.getByLabel('Location').fill('')
    await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
    moved = await sent(app, '/api/calendar/event', () => app.getByRole('button', { name: 'Save changes' }).click())
    await expect(app.getByText(SAVED).last()).toBeVisible()
    await expect.poll(async () => (await offlineStatus(request, base, user)).changes.pending).toBe(3)
  } finally {
    davCmd('start-dav')
  }

  await d.put(`${book}${objectName(uidOf(first.vcf), '.vcf')}`, first.vcf.replace('END:VCARD', 'REV:20260101T000000Z\r\nEND:VCARD'), 'text/vcard')
  await d.put(`${work}${objectName('move-1', '.ics')}`, moved.ics.replace('END:VEVENT', 'LOCATION:Old room\r\nEND:VEVENT'), 'text/calendar')

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 1 })
  expect((await offlineStatus(request, base, user)).changes.failedList.map((f) => [f.kind, f.error])).toEqual([['dav-put', CHANGED]])

  const cards = unfold(await d.list(book))
  expect(cards.map((o) => /FN:(.*?)\r?$/m.exec(o.text)![1])).toEqual(['Max Umbenannt'])
  expect(unfold(await d.list(home))).toEqual([])
  const events = unfold(await d.list(work))
  expect(events.map((o) => o.text.includes('LOCATION:Old room')).sort()).toEqual([false, true])
  expect(events.find((o) => !o.text.includes('LOCATION:Old room'))!.text).toContain('UID:move-1-offline-')
})

test('a concurrent change to organization fields keeps the remote contact and the local edit', async ({ app, request, baseURL, user }) => {
  test.setTimeout(120_000)
  const dav = new Dav(user)
  const book = await dav.mkaddressbook('people', 'People')
  await dav.mkcalendar('personal', 'Personal')
  await copiedDavFixtures(request, baseURL!, user, { calendars: 1, books: 1, events: 0 })
  let first: Record<string, string>
  davCmd('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await app.getByRole('button', { name: '+ New contact' }).click()
    await app.getByLabel('Name').fill('Erika Muster')
    await app.getByLabel('Organization').fill('Studio;Desk')
    first = await sent(app, '/api/contact', () => app.getByRole('button', { name: 'Create', exact: true }).click())
    await app.getByRole('button', { name: 'Edit contact Erika Muster' }).click()
    await app.getByLabel('Email').fill('local@example.test')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.locator('.row .d1', { hasText: 'local@example.test' })).toBeVisible()
  } finally {
    davCmd('start-dav')
  }
  const uid = uidOf(first.vcf)
  expect(first.vcf).toContain('ORG:Studio\\;Desk')
  const remote = first.vcf.replace('ORG:Studio\\;Desk', 'ORG:Studio;Desk')
  await dav.put(book + objectName(uid, '.vcf'), remote, 'text/vcard')
  await request.post(baseURL + '/api/offline/sync', { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).changes.pending, { timeout: 30_000 }).toBe(0)
  const cards = unfold(await dav.list(book))
  expect(cards).toHaveLength(2)
  const original = cards.find((o) => uidOf(o.text) === uid)!.text
  expect(original).toContain('ORG:Studio;Desk')
  expect(original).not.toContain('local@example.test')
  expect(cards.find((o) => uidOf(o.text).startsWith(uid + '-offline-'))!.text).toContain('local@example.test')
  expect((await offlineStatus(request, baseURL!, user)).changes.failedList.map((f) => f.error)).toEqual([CHANGED])
})

test('a move the target calendar refuses leaves the event where it was and says why, also after the failed entry is dismissed', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const d = new Dav(user)
  const home = await d.mkcalendar('personal', 'Personal')
  const work = await d.mkcalendar('work', 'Work')
  await d.mkaddressbook('people', 'People')
  const day = calendarDate(); day.setDate(14)
  const event = (summary: string) => ics('stay-1', [`DTSTART;VALUE=DATE:${ymd(day)}`, `SUMMARY:${summary}`])
  await d.put(`${home}stay.ics`, event('Staying'), 'text/calendar')
  await copiedDavFixtures(request, base, user, { calendars: 2, books: 1, events: 1 })
  const summaries = async (calendar: string) => unfold(await d.list(calendar)).map((o) => /SUMMARY:(.*?)\r?$/m.exec(o.text)![1])
  const openCalendar = () => app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()

  davCmd('stop-dav')
  try {
    await app.reload()
    await openCalendar()
    await app.locator('.chip', { hasText: 'Staying' }).click()
    await app.getByLabel('Title').fill('Moved away')
    await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.locator('.chip', { hasText: 'Moved away' })).toBeVisible()
    await expect(app.locator('.chip', { hasText: 'Staying' })).toHaveCount(0)
    await expect.poll(async () => (await offlineStatus(request, base, user)).changes.pending).toBe(2)
  } finally {
    davCmd('start-dav')
  }

  await d.put(`${work}other.ics`, event('Already here'), 'text/calendar')
  const sync = () => request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await sync()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 2 })
  expect(await summaries(home)).toEqual(['Staying'])
  expect(await summaries(work)).toEqual(['Already here'])

  davCmd('stop-dav')
  try {
    await app.reload()
    await openCalendar()
    await expect(app.locator('.chip', { hasText: 'Staying' })).toBeVisible()
  } finally {
    davCmd('start-dav')
  }

  await openPreferences(app, 'Offline')
  const failed = app.getByTestId('offline-failed')
  await expect(failed).toContainText('The event could not be moved to the other calendar, so it was kept where it was.')
  await failed.getByRole('button', { name: 'Dismiss' }).click()
  await expect(failed).toHaveCount(0)
  await sync()
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes).toMatchObject({ pending: 0, failed: 0 })
  expect(await summaries(home)).toEqual(['Staying'])
})
