import { execFileSync } from 'node:child_process'
import { test, expect, TOKEN } from './fixtures'
import { Dav, ics, ymd } from './dav'
import { davCopied } from './helpers-offline'

const H = { 'x-leoposta-token': TOKEN }
const NOTE = 'Offline — showing the copy on this computer'
const dav = (cmd: 'stop-dav' | 'start-dav') => execFileSync('bash', ['tests/stack/stack.sh', cmd], { stdio: 'pipe' })
const card = (uid: string, lines: string[]) => ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}`, ...lines, 'END:VCARD', ''].join('\r\n')

test('with the CalDAV and CardDAV server stopped, calendars, events (also old ones) and contacts are read from the copy; when it is back the note is gone', async ({ app, request, baseURL, user }) => {
  test.setTimeout(120_000)
  const base = baseURL!
  const d = new Dav(user)
  const cal = await d.mkcalendar('personal', 'Personal')
  const today = new Date()
  await d.put(`${cal}now.ics`, ics('now-1', [`DTSTART;VALUE=DATE:${ymd(today)}`, `DTEND;VALUE=DATE:${ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))}`, 'SUMMARY:Today thing']), 'text/calendar')
  await d.put(`${cal}old.ics`, ics('old-1', ['DTSTART;VALUE=DATE:20210305', 'DTEND;VALUE=DATE:20210306', 'SUMMARY:Old planning']), 'text/calendar')
  const book = await d.mkaddressbook('people', 'People')
  await d.put(`${book}a.vcf`, card('a', ['FN:Erika Muster', 'EMAIL:erika@example.test']), 'text/vcard')
  await d.put(`${book}b.vcf`, card('b', ['FN:Max Beispiel', 'EMAIL:max@example.test']), 'text/vcard')

  await request.post(`${base}/api/offline/sync`, { headers: H, data: { email: user } })
  await davCopied(request, base, user, { events: 2, contacts: 2 })

  dav('stop-dav')
  try {
    await app.reload()
    await expect(app.locator('.sidebar')).toBeVisible()

    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await expect(app.getByText('Today thing').first()).toBeVisible()
    await expect(app.getByText(NOTE)).toBeVisible()
    const old = await (await request.get(`${base}/api/calendar/events?calendar=${encodeURIComponent(cal)}&start=2021-03-01&end=2021-03-31`, { headers: H })).json()
    expect(old.offline).toBe(true)
    expect(old.events.map((e: { summary: string }) => e.summary)).toEqual(['Old planning'])

    await app.locator('.sidebar').getByRole('button', { name: /Contacts/ }).click()
    await expect(app.locator('.contacts')).toBeVisible()
    await app.locator('.c-item', { hasText: 'People' }).click()
    await expect(app.locator('.row .nm', { hasText: 'Erika Muster' })).toBeVisible()
    await expect(app.locator('.row .nm', { hasText: 'Max Beispiel' })).toBeVisible()
    await expect(app.getByText(NOTE)).toBeVisible()
    await app.locator('.search').fill('max@')
    await expect(app.locator('.row .nm')).toHaveText(['Max Beispiel'])
  } finally {
    dav('start-dav')
  }

  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(app.getByText('Today thing').first()).toBeVisible()
  await expect(app.getByText(NOTE)).toHaveCount(0)
  const live = await (await request.get(`${base}/api/calendar/events?calendar=${encodeURIComponent(cal)}&start=2021-03-01&end=2021-03-31`, { headers: H })).json()
  expect(live.offline).toBeUndefined()
  expect(live.events.map((e: { summary: string }) => e.summary)).toEqual(['Old planning'])
})
