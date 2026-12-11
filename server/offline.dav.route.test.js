import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offdav-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offdav-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { openStore } = await import('./lib/offline/store.js')

const EMAIL = 'tester@example.test'
const H = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
let server, base

const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20240301T100000Z\r\nDTEND:20240301T110000Z\r\nSUMMARY:Planning\r\nEND:VEVENT\r\nEND:VCALENDAR'
const VCF = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p\r\nFN:Max Beispiel\r\nEMAIL:max@example.test\r\nEND:VCARD'

function seed() {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  store.setCollections('calendar', [{ href: '/dav/cal/work/', name: 'Work' }])
  store.upsertObjects('calendar', '/dav/cal/work/', [{ href: '/dav/cal/work/a.ics', etag: 'e1', uid: 'a', data: ICS }])
  store.setCollections('card', [{ href: '/dav/card/main/', name: 'Contacts' }])
  store.upsertObjects('card', '/dav/card/main/', [{ href: '/dav/card/main/p.vcf', etag: 'v1', uid: 'p', data: VCF }])
  store.close()
}

const get = async (p) => { const r = await fetch(`${base}${p}`, { headers: H }); return { status: r.status, body: await r.json().catch(() => null) } }

before(async () => {
  state.accounts = [{ id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', davUrl: 'http://127.0.0.1:1/dav/' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable CalDAV or CardDAV server is the error it was', async () => {
  const cal = await get('/api/calendar/calendars')
  assert.equal(cal.status, 502)
  assert.equal(cal.body.code, 'dav_unreachable')
  assert.equal((await get('/api/contacts?book=%2Fdav%2Fcard%2Fmain%2F')).status, 502)
})

test('with a copy and an unreachable server calendars, events, address books and contacts come from the copy', async () => {
  seed()
  const cals = await get('/api/calendar/calendars')
  assert.equal(cals.status, 200)
  assert.equal(cals.body.offline, true)
  assert.deepEqual(cals.body.calendars.map((c) => c.href), ['/dav/cal/work/'])
  const ev = await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/work/')}&start=2024-02-01&end=2024-04-01`)
  assert.equal(ev.status, 200)
  assert.equal(ev.body.offline, true)
  assert.deepEqual(ev.body.events.map((e) => e.summary), ['Planning'])
  const books = await get('/api/contacts/calendars')
  assert.equal(books.status, 200)
  assert.deepEqual(books.body.addressBooks.map((b) => b.href), ['/dav/card/main/'])
  const people = await get(`/api/contacts?book=${encodeURIComponent('/dav/card/main/')}&q=max`)
  assert.equal(people.status, 200)
  assert.equal(people.body.offline, true)
  assert.deepEqual(people.body.contacts.map((c) => c.name), ['Max Beispiel'])
  assert.equal((await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/nope/')}&start=2024-02-01&end=2024-04-01`)).status, 502)
})
