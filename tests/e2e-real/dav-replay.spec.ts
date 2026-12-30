import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { test, expect, TOKEN } from './fixtures'
import { Dav, ics, ymd } from './dav'
import { offlineStatus } from './helpers-offline'

const headers = { 'x-leoposta-token': TOKEN }
const command = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })

test('moving an event offline to a rejected filename replays the edit and later deletes the renamed object', async ({ app, user, request, baseURL }) => {
  test.setTimeout(150000)
  const dav = new Dav(user)
  const home = await dav.mkcalendar('home', 'Home')
  const work = await dav.mkcalendar('work', 'Work')
  const uid = 'a$b@example.test'
  const day = new Date()
  day.setDate(13)
  await dav.put(home + 'source.ics', ics(uid, ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Planning']), 'text/calendar')
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
  const status = () => offlineStatus(request, baseURL!, user)
  await sync()
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', events: 1, calendars: 2 })
  const event = (title: string) => app.locator('.chip', { hasText: title })
  command('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await event('Planning').click()
    await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
    await event('Planning').click()
    await app.getByLabel('Title').fill('Revised')
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect(event('Revised')).toBeVisible()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
  } finally {
    command('start-dav')
  }
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  const stored = Object.entries(await dav.list(work))
  expect(stored).toHaveLength(1)
  expect(stored[0][0]).toContain('uid-' + createHash('sha256').update(uid).digest('hex').slice(0, 32) + '.ics')
  expect(stored[0][1]).toContain('SUMMARY:Revised')
  expect(stored[0][1]).toContain('UID:' + uid)
  expect(await dav.list(home)).toEqual({})
  command('stop-dav')
  try {
    await event('Revised').click()
    app.once('dialog', (dialog) => dialog.accept())
    await app.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(event('Revised')).toHaveCount(0)
    await expect.poll(async () => (await status()).changes.pending).toBe(1)
  } finally {
    command('start-dav')
  }
  expect(Object.keys(await dav.list(work))).toHaveLength(1)
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  await expect.poll(async () => dav.list(work)).toEqual({})
})

test('absolute task links and a calendar-only home work online and offline', async ({ app, user, request, baseURL }) => {
  test.setTimeout(90000)
  app.setDefaultTimeout(15000)
  const dav = new Dav(user)
  const list = await dav.mkcalendar('chores', 'Chores', 'VTODO')
  await dav.put(list + 'task.ics', ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:seed', 'SUMMARY:Planning', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n'), 'text/calendar')
  let copiedEdit = false
  const gateway = http.createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = Buffer.concat(chunks).toString()
      const reply = (content: string) => res.writeHead(207, { 'Content-Type': 'application/xml' }).end(content)
      if (req.method === 'PROPFIND' && req.url === '/') {
        reply('<multistatus xmlns="DAV:"><response><propstat><prop><current-user-principal><href>/principal/</href></current-user-principal></prop></propstat></response></multistatus>')
        return
      }
      if (req.method === 'PROPFIND' && req.url === '/principal/') {
        reply('<multistatus xmlns="DAV:"><response><propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">' + dav.base + '</href></calendar-home-set></prop></propstat></response></multistatus>')
        return
      }
      if (!req.url?.startsWith(dav.base)) { res.writeHead(404).end(); return }
      const fields: Record<string, string> = {}
      for (const field of ['depth', 'content-type', 'if-match', 'if-none-match']) {
        const value = req.headers[field]
        if (typeof value === 'string') fields[field] = value
      }
      const result = await dav.req(req.method!, req.url, body, fields)
      if (body.includes('calendar-multiget') && result.text.includes('SUMMARY:Meeting')) copiedEdit = true
      if (result.status === 207) reply(result.text.replace(/(<(?:\w+:)?href>)\//g, '$1http://' + req.headers.host + '/'))
      else res.writeHead(result.status).end(result.text)
    } catch {
      res.writeHead(502).end()
    }
  })
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve))
  try {
    const address = gateway.address()
    if (!address || typeof address === 'string') throw new Error('No DAV test port')
    const response = await request.put(baseURL + '/api/accounts/' + encodeURIComponent(user), { headers, data: { davUrl: 'http://127.0.0.1:' + address.port + '/' } })
    expect(response.ok()).toBe(true)
    await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
    await expect(app.getByRole('button', { name: /^Planning/ })).toBeVisible()
    await app.getByRole('button', { name: /^Planning/ }).click()
    const editor = app.getByRole('dialog', { name: 'Task' })
    await editor.getByLabel('Title').fill('Meeting')
    await editor.getByRole('button', { name: 'Save' }).click()
    await expect.poll(async () => Object.values(await dav.list(list))[0]).toContain('SUMMARY:Meeting')
    await request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
    await expect.poll(() => copiedEdit, { timeout: 30000 }).toBe(true)
    await expect.poll(async () => (await offlineStatus(request, baseURL!, user)).dav, { timeout: 30000 }).toMatchObject({ state: 'error', error: expect.stringContaining('addressbook-home-set') })
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()))
  }
  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Tasks/ }).click()
  await expect(app.getByRole('button', { name: /^Meeting/ })).toBeVisible()
})
