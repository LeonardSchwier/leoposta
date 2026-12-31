import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { test, expect, DAV_PORT, TOKEN } from './fixtures'
import { openPreferences } from './helpers-actions'
import { Dav, ics, ymd } from './dav'
import { calendarDate, calendarZone } from './calendar-day'
import { offlineStatus } from './helpers-offline'

const headers = { 'x-leoposta-token': TOKEN }
const command = (action: string) => execFileSync('bash', ['tests/stack/stack.sh', action], { stdio: 'pipe' })

test.use({ timezoneId: calendarZone })

test('moving an event offline to a rejected filename replays the edit and later deletes the renamed object', async ({ app, user, request, baseURL }) => {
  test.setTimeout(150000)
  const dav = new Dav(user)
  const home = await dav.mkcalendar('home', 'Home')
  const work = await dav.mkcalendar('work', 'Work')
  const uid = 'a$b@example.test'
  const day = calendarDate()
  day.setDate(13)
  await dav.put(home + 'source.ics', ics(uid, ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Planning']), 'text/calendar')
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
  const status = () => offlineStatus(request, baseURL!, user)
  await sync()
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', events: 1, calendars: 2 })
  const event = (title: string) => app.locator('.chip', { hasText: title })
  const staleSave = () => request.put(baseURL + '/api/calendar/event', {
    headers,
    data: { calendar: home, href: home + 'source.ics', uid, ics: ics(uid, ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Stale']) }
  })
  let target = ''
  command('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await event('Planning').click()
    await app.getByLabel('Target calendar').selectOption({ label: 'Work' })
    await app.getByRole('button', { name: 'Save changes' }).click()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
    expect((await staleSave()).status()).toBe(409)
    expect((await status()).changes.pending).toBe(2)
    await event('Planning').click()
    await expect(app.getByLabel('Target calendar')).toHaveValue(work)
    await app.getByLabel('Title').fill('Revised')
    const update = app.waitForRequest(req => req.method() === 'PUT' && new URL(req.url()).pathname === '/api/calendar/event')
    await app.getByRole('button', { name: 'Save changes' }).click()
    target = (await update).postDataJSON().href
    expect(target.startsWith(work)).toBe(true)
    await expect(event('Revised')).toBeVisible()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
  } finally {
    command('start-dav')
  }
  expect((await staleSave()).status()).toBe(409)
  const updated = await request.put(baseURL + '/api/calendar/event', {
    headers,
    data: { calendar: work, href: target, uid, ics: ics(uid, ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Revised', 'LOCATION:New room']) }
  })
  expect(updated.ok()).toBe(true)
  expect(await updated.json()).toMatchObject({ success: true, queued: true })
  expect((await status()).changes.pending).toBe(2)
  expect(await dav.list(work)).toEqual({})
  expect((await dav.list(home))[home + 'source.ics']).toContain('SUMMARY:Planning')
  await sync()
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  const stored = Object.entries(await dav.list(work))
  expect(stored).toHaveLength(1)
  expect(stored[0][0]).toContain('uid-' + createHash('sha256').update(uid).digest('hex').slice(0, 32) + '.ics')
  expect(stored[0][1]).toContain('SUMMARY:Revised')
  expect(stored[0][1]).toContain('LOCATION:New room')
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

test('reconnecting shows the pending calendar edit and a second move leaves one destination', async ({ app, user, request, baseURL }) => {
  test.setTimeout(150000)
  const dav = new Dav(user)
  const home = await dav.mkcalendar('home', 'Home')
  const work = await dav.mkcalendar('work', 'Work')
  const team = await dav.mkcalendar('team', 'Team')
  const day = calendarDate()
  day.setDate(13)
  const date = 'DTSTART;VALUE=DATE:' + ymd(day)
  const uid = 'planning'
  const original = ics(uid, [date, 'SUMMARY:Planning'])
  await dav.put(home + 'source.ics', original, 'text/calendar')
  const status = () => offlineStatus(request, baseURL!, user)
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
  expect((await sync()).ok()).toBe(true)
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', events: 1, calendars: 3 })
  const event = (title: string) => app.locator('.chip', { hasText: title })
  const target = app.getByLabel('Target calendar')
  const save = app.getByRole('button', { name: 'Save changes' })
  command('stop-dav')
  try {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await event('Planning').click()
    await target.selectOption({ label: 'Work' })
    await app.getByLabel('Title').fill('Revised')
    await save.click()
    await expect(event('Revised')).toBeVisible()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
  } finally {
    command('start-dav')
  }
  await dav.put(work + 'later.ics', ics('later', [date, 'SUMMARY:Another event']), 'text/calendar')
  await event('Revised').click()
  await expect(target).toHaveValue(work)
  await app.getByLabel('Title').fill('Reconnected')
  await save.click()
  await expect(event('Reconnected')).toBeVisible()
  await expect(event('Another event')).toBeVisible()
  await expect(event('Planning')).toHaveCount(0)
  expect(Object.keys(await dav.list(work))).toEqual([work + 'later.ics'])
  const stale = await request.put(baseURL + '/api/calendar/event', {
    headers, data: { calendar: team, uid, from: home + 'source.ics', ics: original }
  })
  expect(stale.status()).toBe(409)
  expect((await status()).changes.pending).toBe(2)
  expect(await dav.list(team)).toEqual({})
  await event('Reconnected').click()
  await expect(target).toHaveValue(work)
  await target.selectOption({ label: 'Team' })
  await app.getByLabel('Title').fill('Team meeting')
  await save.click()
  await expect(event('Team meeting')).toHaveCount(1)
  await expect(event('Another event')).toBeVisible()
  await expect(event('Reconnected')).toHaveCount(0)
  await expect(event('Planning')).toHaveCount(0)
  await event('Team meeting').click()
  await expect(target).toHaveValue(team)
  await app.getByRole('button', { name: 'Cancel' }).click()
  expect((await sync()).ok()).toBe(true)
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  expect(await dav.list(home)).toEqual({})
  expect(Object.keys(await dav.list(work))).toEqual([work + 'later.ics'])
  const result = Object.values(await dav.list(team))
  expect(result).toHaveLength(1)
  expect(result[0]).toContain('SUMMARY:Team meeting')
  expect(result[0]).toContain('UID:planning')
  await app.getByRole('button', { name: 'Today' }).click()
  await expect(event('Team meeting')).toHaveCount(1)
  await expect(event('Planning')).toHaveCount(0)
})

for (const [uid, example] of [['meeting', 'a plain UID'], ['room/slot', 'a rejected filename']]) {
  test(`a refused intermediate calendar keeps the original event and the final edit offline with ${example}`, async ({ app, user, request, baseURL }) => {
    test.setTimeout(150000)
    const dav = new Dav(user)
    const home = await dav.mkcalendar('home', 'Home')
    const work = await dav.mkcalendar('work', 'Work')
    const team = await dav.mkcalendar('team', 'Team')
    const day = calendarDate()
    day.setDate(13)
    await dav.put(home + 'meeting.ics', ics(uid, ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Planning']), 'text/calendar')
    const status = () => offlineStatus(request, baseURL!, user)
    const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
    let disconnected = false
    let refused = 0
    const forwarded: string[] = []
    const gateway = http.createServer((req, res) => {
      if (disconnected) { res.destroy(); return }
      if (req.method === 'PUT' && req.url?.startsWith(work)) {
        refused++
        req.resume()
        res.writeHead(403).end()
        return
      }
      if (req.method === 'PUT' && req.url?.startsWith(team) && /%2f/i.test(req.url)) {
        req.resume()
        res.writeHead(403).end()
        return
      }
      if (req.method === 'PUT' || req.method === 'DELETE') forwarded.push(req.method)
      const upstream = http.request({
        hostname: '127.0.0.1', port: DAV_PORT, path: req.url, method: req.method, headers: req.headers
      }, response => {
        res.writeHead(response.statusCode!, response.headers)
        response.pipe(res)
      })
      upstream.on('error', () => res.destroy())
      req.pipe(upstream)
    })
    await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve))
    try {
      const address = gateway.address()
      if (!address || typeof address === 'string') throw new Error('No DAV test port')
      const response = await request.put(baseURL + '/api/accounts/' + encodeURIComponent(user), {
        headers, data: { davUrl: 'http://127.0.0.1:' + address.port + dav.base }
      })
      expect(response.ok()).toBe(true)
      expect((await sync()).ok()).toBe(true)
      await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', events: 1, calendars: 3 })
      const open = async () => {
        await app.reload()
        await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
      }
      const event = (title: string) => app.locator('.chip', { hasText: title })
      const move = async (before: string, label: string, title: string) => {
        await event(before).click()
        await app.getByLabel('Target calendar').selectOption({ label })
        await app.getByLabel('Title').fill(title)
        await app.getByRole('button', { name: 'Save changes' }).click()
        await expect(event(title)).toBeVisible()
      }
      disconnected = true
      await open()
      await move('Planning', 'Work', 'Temporary meeting')
      await expect.poll(async () => (await status()).changes.pending).toBe(2)
      disconnected = false
      await move('Temporary meeting', 'Team', 'Final meeting')
      await expect.poll(async () => (await status()).changes.pending).toBe(4)
      expect((await sync()).ok()).toBe(true)
      await expect.poll(async () => (await status()).changes.pending, { timeout: 30000 }).toBe(0)
      expect(refused).toBe(uid.includes('/') ? 2 : 1)
      expect(forwarded).toEqual([])
      expect(Object.keys(await dav.list(home))).toEqual([home + 'meeting.ics'])
      expect((await dav.list(home))[home + 'meeting.ics']).toContain('SUMMARY:Planning')
      expect(await dav.list(work)).toEqual({})
      expect(await dav.list(team)).toEqual({})
      expect((await status()).changes.failed).toBe(4)
      disconnected = true
      await open()
      await expect(event('Planning')).toBeVisible()
      await expect(event('Temporary meeting')).toHaveCount(0)
      await event('Final meeting').click()
      await expect(app.getByLabel('Target calendar')).toHaveValue(team)
      await app.getByRole('button', { name: 'Cancel' }).click()
      await openPreferences(app, 'Offline')
      await expect(app.getByTestId('offline-failed')).toContainText('kept where it was')
      disconnected = false
      await open()
      await event('Final meeting').click()
      await expect(app.getByLabel('Target calendar')).toHaveValue(team)
      await app.getByLabel('Title').fill('Confirmed meeting')
      await app.getByRole('button', { name: 'Save changes' }).click()
      await expect(event('Confirmed meeting')).toHaveCount(1)
      await expect.poll(async () => (await status()).changes.pending).toBe(2)
      expect(forwarded).toEqual([])
      expect((await sync()).ok()).toBe(true)
      await expect.poll(async () => (await status()).changes.pending, { timeout: 30000 }).toBe(0)
      expect(forwarded).toEqual(['PUT', 'DELETE'])
      expect(await dav.list(home)).toEqual({})
      expect(await dav.list(work)).toEqual({})
      const result = await dav.list(team)
      expect(Object.keys(result)).toHaveLength(1)
      expect(Object.values(result)[0]).toContain('SUMMARY:Confirmed meeting')
      expect(Object.values(result)[0]).toContain('UID:' + uid)
      if ((await status()).changes.failed > 0) {
        await openPreferences(app, 'Offline')
        await app.getByTestId('offline-failed').getByRole('button', { name: 'Dismiss' }).click()
        await expect(app.getByTestId('offline-failed')).toHaveCount(0)
      }
      expect((await sync()).ok()).toBe(true)
      await expect.poll(async () => (await status()).changes).toMatchObject({ failed: 0, pending: 0 })
      expect(await dav.list(team)).toEqual(result)
      expect(forwarded).toEqual(['PUT', 'DELETE'])
      disconnected = true
      await open()
      await expect(event('Confirmed meeting')).toHaveCount(1)
      await expect(event('Final meeting')).toHaveCount(0)
      await expect(event('Temporary meeting')).toHaveCount(0)
      await expect(event('Planning')).toHaveCount(0)
    } finally {
      gateway.closeAllConnections()
      await new Promise<void>(resolve => gateway.close(() => resolve()))
    }
  })
}

test('closing after a second offline move request keeps the entire move even if its response is lost', async ({ app, user, request, baseURL }) => {
  test.setTimeout(150000)
  const dav = new Dav(user)
  const home = await dav.mkcalendar('home', 'Home')
  const work = await dav.mkcalendar('work', 'Work')
  const team = await dav.mkcalendar('team', 'Team')
  const day = calendarDate()
  day.setDate(13)
  await dav.put(home + 'original.ics', ics('project', ['DTSTART;VALUE=DATE:' + ymd(day), 'SUMMARY:Planning']), 'text/calendar')
  const status = () => offlineStatus(request, baseURL!, user)
  const sync = () => request.post(baseURL + '/api/offline/sync', { headers, data: { email: user } })
  expect((await sync()).ok()).toBe(true)
  await expect.poll(async () => (await status()).dav, { timeout: 30000 }).toMatchObject({ state: 'idle', events: 1, calendars: 3 })
  const open = async () => {
    await app.reload()
    await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  }
  const event = (title: string) => app.locator('.chip', { hasText: title })
  const prepare = async (before: string, label: string, title: string) => {
    await event(before).click()
    await app.getByLabel('Target calendar').selectOption({ label })
    await app.getByLabel('Title').fill(title)
  }
  const save = app.getByRole('button', { name: 'Save changes' })
  const removals: string[] = []
  app.on('request', req => {
    if (req.method() === 'DELETE' && new URL(req.url()).pathname === '/api/calendar/event') removals.push(req.method())
  })
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let received: unknown
  command('stop-dav')
  try {
    await open()
    await prepare('Planning', 'Work', 'Temporary meeting')
    await save.click()
    await expect(event('Temporary meeting')).toBeVisible()
    await expect.poll(async () => (await status()).changes.pending).toBe(2)
    await prepare('Temporary meeting', 'Team', 'Team meeting')
    await app.route(url => url.pathname === '/api/calendar/event', async route => {
      const response = await route.fetch()
      received = await response.json()
      await released
      await route.fulfill({ response })
    }, { times: 1 })
    await save.click()
    await expect.poll(() => received).toBeTruthy()
    expect((await status()).changes.pending).toBe(4)
    expect(received).toMatchObject({ success: true, queued: true, sourceQueued: true })
    await open()
    release()
    await expect(event('Team meeting')).toHaveCount(1)
    await expect(event('Temporary meeting')).toHaveCount(0)
    await expect(event('Planning')).toHaveCount(0)
    expect(removals).toEqual([])
  } finally {
    release()
    command('start-dav')
  }
  expect((await sync()).ok()).toBe(true)
  await expect.poll(async () => (await status()).changes, { timeout: 30000 }).toMatchObject({ pending: 0, failed: 0 })
  expect(await dav.list(home)).toEqual({})
  expect(await dav.list(work)).toEqual({})
  const results = Object.values(await dav.list(team))
  expect(results).toHaveLength(1)
  expect(results[0]).toContain('SUMMARY:Team meeting')
  expect(results[0]).toContain('UID:project')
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
