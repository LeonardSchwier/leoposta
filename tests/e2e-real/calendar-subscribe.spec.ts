import http from 'node:http'
import f from '../../docs/contracts/calendar-subscriptions.json' with { type: 'json' }
import { test, expect, TOKEN } from './fixtures'
import { calendarSubscribePort } from './stateDir'

test.use({ allowApiErrors: [/calendar\/subscriptions -> (400|422)|status of (400|422)/] })

const today = new Date()
const day = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(today.getDate()).padStart(2, '0')}`
const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Example holidays', 'BEGIN:VEVENT', 'UID:founding', 'SUMMARY:Founding day', `DTSTART;VALUE=DATE:${day}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n')
let server: http.Server

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/' + f.host + f.path) {
      res.writeHead(200, { 'content-type': 'text/calendar' }).end(f.invalid)
      return
    }
    if (req.url !== '/calendar.example.test/holidays.ics') { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'text/calendar' }).end(ics)
  })
  await new Promise<void>((resolve) => server.listen(calendarSubscribePort(), '127.0.0.1', resolve))
})

test.afterAll(async () => { await new Promise((resolve) => server.close(resolve)) })

test.afterEach(async ({ request, baseURL }) => {
  const headers = { 'x-leoposta-token': TOKEN }
  const { subscriptions } = await (await request.get(`${baseURL}/api/calendar/subscriptions`, { headers })).json()
  for (const sub of subscriptions) await request.delete(`${baseURL}/api/calendar/subscriptions/${sub.id}`, { headers })
})

test('a public calendar is subscribed by its address, shown read-only, renamed and removed', async ({ app, request, baseURL }) => {
  const names = async () => (await (await request.get(`${baseURL}/api/calendar/subscriptions`, { headers: { 'x-leoposta-token': TOKEN } })).json()).subscriptions.map((s: { name: string }) => s.name)
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  const subs = app.getByTestId('subscriptions')
  const address = subs.getByRole('textbox', { name: 'Calendar address' })
  const subscribe = subs.getByRole('button', { name: 'Subscribe' })

  await address.fill('https://127.0.0.1/holidays.ics')
  await subscribe.click()
  await expect(subs.getByRole('alert')).toContainText('public servers')
  await address.fill('webcal://calendar.example.test/gone.ics')
  await subscribe.click()
  await expect(subs.getByRole('alert')).toContainText('answered 404')
  await address.fill(f.url)
  await subscribe.click()
  await expect(subs.getByRole('alert')).toContainText('The address does not hold a calendar.')
  await expect(address).toHaveValue(f.url)
  await expect(subs.getByRole('checkbox')).toHaveCount(0)
  expect(await names()).toEqual([])

  await address.fill('webcal://calendar.example.test/holidays.ics')
  await subscribe.click()
  await expect(subs.getByRole('checkbox', { name: 'Example holidays' })).toBeChecked()
  const chip = app.locator('.chip', { hasText: 'Founding day' })
  await chip.click()
  const dialog = app.getByRole('dialog', { name: 'Founding day' })
  await expect(dialog).toContainText('read-only')
  await expect(dialog.getByRole('button', { name: /Delete|Save/ })).toHaveCount(0)
  await app.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)

  await subs.getByRole('button', { name: 'Rename Example holidays' }).click()
  await subs.getByRole('textbox', { name: 'New name for Example holidays' }).fill('Bank holidays')
  await subs.getByRole('button', { name: 'Save' }).click()
  await expect(subs.getByRole('checkbox', { name: 'Bank holidays' })).toBeVisible()
  await expect.poll(names).toEqual(['Bank holidays'])

  await app.reload()
  await app.locator('.sidebar').getByRole('button', { name: /Calendar/ }).click()
  await expect(chip).toBeVisible()
  await subs.getByRole('checkbox', { name: 'Bank holidays' }).uncheck()
  await expect(chip).toHaveCount(0)

  app.once('dialog', (d) => d.accept())
  await subs.getByRole('button', { name: 'Remove Bank holidays' }).click()
  await expect(subs.getByRole('checkbox', { name: 'Bank holidays' })).toHaveCount(0)
  await expect.poll(names).toEqual([])
})
