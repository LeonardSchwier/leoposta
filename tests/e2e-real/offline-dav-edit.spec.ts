import { execFileSync } from 'node:child_process'
import type { Page } from '@playwright/test'
import { test, expect, TOKEN } from './fixtures'
import { calendarDate, calendarZone } from './calendar-day'
import { Dav, ics, ymd } from './dav'
import { openPreferences } from './helpers-actions'
import { davCopied, offlineStatus } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const SAVED = 'Saved on this computer. It will reach the server when it can be reached.'
const davCmd = (cmd: 'stop-dav' | 'start-dav') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
const card = (uid: string, lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD', ''].join('\r\n')
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const cell = (app: Page, d: Date) => app.locator(`.cell[data-date="${iso(d)}"]`)

test.use({ timezoneId: calendarZone, allowApiErrors: [/api\/idle/] })

test('events and contacts edited with the CalDAV/CardDAV server stopped reach it when it is back; a change made elsewhere meanwhile keeps the edit as a copy', async ({ app, request, baseURL, user }) => {
  test.setTimeout(150_000)
  const base = baseURL!
  const d = new Dav(user)
  const cal = await d.mkcalendar('personal', 'Personal')
  const book = await d.mkaddressbook('people', 'People')
  const standup = calendarDate(); standup.setDate(12)
  const dentist = calendarDate(); dentist.setDate(14)
  const standupIcs = (summary: string) => ics('standup-1', [`DTSTART:${ymd(standup)}T080000Z`, `DTEND:${ymd(standup)}T083000Z`, `SUMMARY:${summary}`])
  await d.put(`${cal}standup.ics`, standupIcs('Standup'), 'text/calendar')
  await d.put(`${book}erika.vcf`, card('erika', ['FN:Erika Muster', 'EMAIL:erika@example.test']), 'text/vcard')
  await d.put(`${book}max.vcf`, card('max', ['FN:Max Beispiel', 'EMAIL:max@example.test']), 'text/vcard')
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await davCopied(request, base, user, { events: 1, contacts: 2 })

  davCmd('stop-dav')
  let restarted = false
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await expect(app.locator('.calendar')).toBeVisible()
    await expect(cell(app, standup).locator('.chip', { hasText: 'Standup' })).toBeVisible()

    await cell(app, dentist).click()
    await app.getByLabel('Title').fill('Offline dentist')
    await app.getByLabel('Start time').fill('09:30')
    await app.getByLabel('End time').fill('10:15')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(cell(app, dentist).locator('.chip', { hasText: 'Offline dentist' })).toBeVisible()
    await expect(app.getByText(SAVED).last()).toBeVisible()

    await cell(app, standup).locator('.chip', { hasText: 'Standup' }).click()
    await app.getByLabel('Title').fill('Standup moved')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(cell(app, standup).locator('.chip', { hasText: 'Standup moved' })).toBeVisible()

    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await app.getByRole('button', { name: '+ New contact' }).click()
    await app.getByLabel('Name').fill('Zoë Offline')
    await app.getByLabel('Email').fill('zoe@example.test')
    await app.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(app.locator('.row .nm', { hasText: 'Zoë Offline' })).toBeVisible()
    app.once('dialog', (dlg) => dlg.accept())
    await app.getByRole('button', { name: 'Delete contact Max Beispiel' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Max Beispiel' })).toHaveCount(0)

    expect((await offlineStatus(request, base, user)).changes.pending).toBe(4)
    expect(Object.keys(await d.list(cal).catch(() => ({})))).toEqual([])
  } finally {
    davCmd('start-dav')
    restarted = true
  }
  expect(restarted).toBe(true)

  await d.put(`${cal}standup.ics`, standupIcs('Standup changed elsewhere'), 'text/calendar')
  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await expect.poll(async () => (await offlineStatus(request, base, user)).changes, { timeout: 30_000 }).toMatchObject({ pending: 0, failed: 1 })

  const status = await offlineStatus(request, base, user)
  expect(status.changes.failedList.map((f) => [f.kind, f.error])).toEqual([['dav-put', 'It was changed on the server meanwhile. Your edit was saved as a separate copy.']])

  const events = Object.values(await d.list(cal)).map((t) => t.replace(/\r?\n[ \t]/g, ''))
  expect(events).toHaveLength(4 - 1)
  expect(events.filter((t) => t.includes('SUMMARY:Offline dentist'))).toHaveLength(1)
  expect(events.filter((t) => t.includes('SUMMARY:Standup changed elsewhere'))).toHaveLength(1)
  const copy = events.filter((t) => t.includes('SUMMARY:Standup moved'))
  expect(copy).toHaveLength(1)
  expect(copy[0]).toMatch(/UID:standup-1-offline-/)

  const cards = Object.values(await d.list(book)).map((t) => t.replace(/\r?\n[ \t]/g, ''))
  expect(cards.map((t) => /FN:(.+)/.exec(t)![1].trim()).sort()).toEqual(['Erika Muster', 'Zoë Offline'])
})

test('offline replay preserves a concurrent edit and gives the conflict copy a literal UID', async ({ app, request, baseURL, user }) => {
  const d = new Dav(user)
  const cal = await d.mkcalendar('work', 'Work')
  await d.mkaddressbook('people', 'People')
  const date = calendarDate()
  const event = (title: string) => ics('meeting-$$', [`DTSTART:${ymd(date)}T080000Z`, `DTEND:${ymd(date)}T083000Z`, `SUMMARY:${title}`])
  await d.put(`${cal}meeting.ics`, event('Briefing'), 'text/calendar')
  const sync = () => request.post(`${baseURL}/api/offline/sync`, { headers: H, data: { email: user } })
  await sync()
  await davCopied(request, baseURL!, user, { events: 1, contacts: 0 })
  await openPreferences(app, 'Offline')
  await expect(app.getByTestId('offline-used')).toContainText('calendars and contacts')
  const usage = (await offlineStatus(request, baseURL!, user)).usage
  expect(usage.dav).toBeGreaterThan(0)
  expect(usage.total).toBe(usage.mail + usage.index + usage.dav)
  await app.getByRole('button', { name: 'Close preferences' }).click()
  davCmd('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await cell(app, date).locator('.chip', { hasText: 'Briefing' }).click()
    await app.getByLabel('Title').fill('My change')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(app.getByText(SAVED).last()).toBeVisible()
  } finally {
    davCmd('start-dav')
  }
  await d.put(`${cal}meeting.ics`, event('External change'), 'text/calendar')
  await sync()
  await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).changes.failed).toBe(1)
  const items = Object.values(await d.list(cal))
  expect(items.find(t => t.includes('SUMMARY:My change'))).toContain('UID:meeting-$$-offline-')
  expect(items.find(t => t.includes('SUMMARY:External change'))).toContain('UID:meeting-$$')
})
