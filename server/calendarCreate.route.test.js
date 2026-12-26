import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'create-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-create-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')

const EMAIL = 'erika@example.test'
const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20270112T140000\r\nSUMMARY:Planung\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
const puts = []
let dav, server, base

before(async () => {
  dav = http.createServer((req, res) => {
    req.resume()
    if (req.method === 'PUT') puts.push(req.headers)
    res.statusCode = req.method === 'PUT' ? 412 : 207
    res.end('<d:multistatus xmlns:d="DAV:"/>')
  })
  await new Promise((r) => dav.listen(0, '127.0.0.1', r))
  state.accounts = [{ id: 'acct-create', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', davUrl: `http://127.0.0.1:${dav.address().port}/dav/`, davUser: EMAIL, davPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => dav.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('create: true never replaces an event and says that it is already there', async () => {
  const r = await fetch(`${base}/api/calendar/event`, {
    method: 'PUT', headers: { 'x-leoposta-token': TOKEN, 'x-account': EMAIL, 'content-type': 'application/json' },
    body: JSON.stringify({ calendar: '/dav/cal/', ics: ICS, uid: 'a', create: true, etag: 'e1' })
  })
  assert.equal(r.status, 409)
  assert.equal((await r.json()).error, 'This event is already in your calendar.')
  assert.equal(puts[0]['if-none-match'], '*')
  assert.equal(puts[0]['if-match'], undefined)
})
