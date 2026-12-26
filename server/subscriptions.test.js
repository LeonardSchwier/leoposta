import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'subscribe-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-subscribe-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const calendar = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'X-WR-CALNAME:Holidays\\, example', ...events, 'END:VCALENDAR', ''].join('\r\n')
const event = (uid, ...lines) => ['BEGIN:VEVENT', `UID:${uid}`, ...lines, 'END:VEVENT'].join('\r\n')
const holiday = calendar(event('one', 'SUMMARY:Founding day', 'DTSTART;VALUE=DATE:20260310', `DESCRIPTION:${'x'.repeat(3000)}`))

const asked = []
let stack, server, base

before(async () => {
  stack = http.createServer((req, res) => {
    asked.push(req.url)
    if (req.url === '/calendar.example.test/holidays.ics') return res.end(holiday)
    if (req.url === '/calendar.example.test/page.ics') return res.end('<html></html>')
    res.writeHead(404).end()
  })
  await new Promise((r) => stack.listen(0, '127.0.0.1', r))
  process.env.LEOPOSTA_CALENDAR_SUBSCRIBE_URL = `http://127.0.0.1:${stack.address().port}/`
  const { createApp } = await import('./index.js')
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}/api/calendar/subscriptions`
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => stack.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

const call = async (method, route = '', body) => {
  const res = await fetch(base + route, { method, headers: { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }, body: body && JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}
const stored = () => JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'subscriptions.json'), 'utf-8'))

test('local and non-https addresses are refused without any request', async () => {
  for (const url of ['https://127.0.0.1/a.ics', 'webcal://[::1]/a.ics', 'https://localhost/a.ics', 'http://calendar.example.test/a.ics', 'https://calendar.example.test:8443/a.ics', 'file:///etc/passwd', '']) {
    assert.equal((await call('POST', '', { url })).status, 400, url)
  }
  assert.deepEqual(asked, [])
})

test('an address that holds no calendar is refused and nothing is stored', async () => {
  for (const [file, message] of [['page.ics', /does not hold a calendar/], ['gone.ics', /answered 404/]]) {
    const r = await call('POST', '', { url: `https://calendar.example.test/${file}` })
    assert.equal(r.status, 422)
    assert.match(r.body.error, message)
  }
  assert.deepEqual((await call('GET')).body.subscriptions, [])
})

test('subscribe, read the events from the cached copy, rename and remove', async () => {
  asked.length = 0
  const added = await call('POST', '', { url: 'webcal://calendar.example.test/holidays.ics' })
  assert.equal(added.status, 200)
  const { id, name, host } = added.body.subscription
  assert.deepEqual([name, host], ['Holidays, example', 'calendar.example.test'])
  assert.deepEqual(stored(), [{ id, url: 'https://calendar.example.test/holidays.ics', name }])
  assert.equal((await call('POST', '', { url: 'https://calendar.example.test/holidays.ics' })).status, 409)

  const events = await call('GET', `/${id}/events?start=2026-03-01&end=2026-03-31`)
  assert.equal(events.body.events[0].summary, 'Founding day')
  assert.equal(events.body.events[0].description.length, 2000)
  assert.equal(events.body.events[0].ics, undefined)
  assert.equal(asked.length, 1)
  assert.equal((await call('GET', `/${id}/events`)).status, 400)
  assert.equal((await call('GET', `/${id}/events?start=1900-01-01&end=2900-01-01`)).status, 400)

  assert.equal((await call('PATCH', `/${id}`, { name: '  ' })).status, 400)
  assert.equal((await call('PATCH', `/${id}`, { name: 'Bank holidays' })).status, 200)
  assert.equal(stored()[0].name, 'Bank holidays')
  assert.equal((await call('DELETE', `/${id}`)).status, 200)
  assert.deepEqual(stored(), [])
  assert.equal((await call('GET', `/${id}/events?start=2026-03-01&end=2026-03-31`)).status, 404)
  assert.equal((await call('DELETE', `/${id}`)).status, 404)
})
