import http from 'node:http'
import f from '../../docs/contracts/calendar-subscriptions.json' with { type: 'json' }
import { test, expect, TOKEN } from './fixtures'
import { Dav, ics, ymd } from './dav'
import { calendarDate, calendarZone } from './calendar-day'
import { calendarSubscribePort } from './stateDir'

test.use({ timezoneId: calendarZone })

test('ten calendar subscriptions survive a rejected first download, reopen from the copy and release a slot on removal', async ({ app, request, baseURL, user }) => {
  const headers = { 'x-leoposta-token': TOKEN }
  const api = baseURL + '/api/calendar/subscriptions'
  const owned = new Set<string>()
  const list = async () => {
    const response = await request.get(api, { headers })
    expect(response.status()).toBe(200)
    return (await response.json()).subscriptions as { id: string, name: string, host: string }[]
  }
  const add = async (url: string, name: string, status = 200) => {
    const response = await request.post(api, { headers, data: { url, name } })
    const body = await response.json()
    if (body.subscription) owned.add(body.subscription.id)
    expect(response.status()).toBe(status)
    return body
  }
  const dav = new Dav(user)
  const calendar = await dav.mkcalendar('personal', 'Personal')
  expect(await dav.list(calendar)).toEqual({})
  expect(await list()).toEqual([])
  const date = ymd(calendarDate(new Date(await app.evaluate(() => Date.now()))))
  const feed = (title: string) => ics(f.uid, [`SUMMARY:${title}`, `DTSTART;VALUE=DATE:${date}`])
  const garden = '/' + f.host + f.path
  const path = (i: number) => '/slot-' + i + '.ics'
  const url = (i: number) => 'https://' + f.host + path(i)
  const calls = new Map<string, number>()
  let credentials = false
  let content = f.invalid
  const provider = http.createServer((req, res) => {
    const target = req.url ?? ''
    if (req.method !== 'GET') { res.writeHead(405).end(); return }
    calls.set(target, (calls.get(target) ?? 0) + 1)
    if (req.headers.authorization || req.headers.cookie || req.headers['proxy-authorization'] || req.headers['x-leoposta-token']) {
      credentials = true
      res.writeHead(403).end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/calendar' }).end(target === garden ? content : f.empty)
  })
  await new Promise<void>((resolve, reject) => {
    provider.once('error', reject)
    provider.listen(calendarSubscribePort(), '127.0.0.1', resolve)
  })
  try {
    for (let i = 1; i < f.maxSubscriptions; i++) await add(url(i), 'Slot ' + i)
    const previous = await list()
    expect(previous).toHaveLength(f.maxSubscriptions - 1)
    const invalid = await add(f.url, f.name, 422)
    expect(invalid.error).toBe('The address does not hold a calendar.')
    expect(await list()).toEqual(previous)
    expect(calls.get(garden)).toBe(1)

    content = feed(f.first)
    const open = () => app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
    await open()
    const subs = app.getByTestId('subscriptions')
    await expect(subs.getByRole('checkbox')).toHaveCount(previous.length)
    await subs.getByRole('textbox', { name: 'Calendar address' }).fill(f.url)
    await subs.getByRole('textbox', { name: 'Name of the subscription' }).fill(f.name)
    const reads: string[] = []
    app.on('response', response => {
      const path = new URL(response.url()).pathname
      if (response.status() === 200 && path.endsWith('/events')) reads.push(path)
    })
    const added = app.waitForResponse(response => response.url() === api && response.request().method() === 'POST')
    await subs.getByRole('button', { name: 'Subscribe' }).click()
    const response = await added
    expect(response.status()).toBe(200)
    const { subscription: record } = await response.json()
    const id = record.id as string
    owned.add(id)
    await expect(subs.getByRole('checkbox', { name: f.name })).toBeChecked()
    expect(record).toEqual({ id, name: f.name, host: f.host })
    expect(await list()).toEqual([...previous, record])
    for (let i = 1; i < f.maxSubscriptions; i++) expect(calls.get('/' + f.host + path(i))).toBe(1)
    const chip = app.locator('.chip', { hasText: f.first })
    const eventReads = () => reads.filter(path => path === '/api/calendar/subscriptions/' + id + '/events')
    await chip.click()
    const dialog = app.getByRole('dialog', { name: f.first })
    await expect(dialog).toContainText('read-only')
    await expect(dialog.getByRole('button', { name: /Delete|Save/ })).toHaveCount(0)
    await app.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(eventReads()).toHaveLength(1)
    expect(calls.get(garden)).toBe(2)
    content = feed(f.second)
    await app.reload()
    await open()
    await expect(chip).toBeVisible()
    await expect(app.locator('.chip', { hasText: f.second })).toHaveCount(0)
    expect(eventReads()).toHaveLength(2)
    expect(calls.get(garden)).toBe(2)

    const spare = f.maxSubscriptions + 1
    const refused = await add(url(spare), 'Replacement', 409)
    expect(refused.error).toBe(`At most ${f.maxSubscriptions} calendars can be subscribed to.`)
    expect(calls.has('/' + f.host + path(spare))).toBe(false)
    expect(await list()).toEqual([...previous, record])
    await subs.getByRole('button', { name: 'Rename ' + f.name }).click()
    await subs.getByRole('textbox', { name: 'New name for ' + f.name }).fill(f.renamed)
    await subs.getByRole('button', { name: 'Save' }).click()
    await expect(subs.getByRole('checkbox', { name: f.renamed })).toBeChecked()
    expect(await list()).toEqual([...previous, { ...record, name: f.renamed }])
    await chip.click()
    await expect(dialog).toContainText(f.renamed)
    await app.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(calls.get(garden)).toBe(2)
    const confirmation = app.waitForEvent('dialog')
    app.once('dialog', prompt => prompt.accept())
    await subs.getByRole('button', { name: 'Remove ' + f.renamed }).click()
    expect((await confirmation).message()).toContain(f.renamed)
    await expect(subs.getByRole('checkbox')).toHaveCount(previous.length)
    await expect(chip).toHaveCount(0)
    expect(await list()).toEqual(previous)
    owned.delete(id)
    const replacement = (await add(url(spare), 'Replacement')).subscription
    expect(replacement.id).not.toBe(id)
    expect(await list()).toEqual([...previous, replacement])
    expect(calls.get('/' + f.host + path(spare))).toBe(1)
    expect(credentials).toBe(false)
    expect(await dav.list(calendar)).toEqual({})
  } finally {
    await new Promise<void>(resolve => provider.close(() => resolve()))
    for (const id of owned) await request.delete(api + '/' + id, { headers })
  }
})
