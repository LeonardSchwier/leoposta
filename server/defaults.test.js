import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'defaults-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-defaults-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
const ERIKA = 'erika@example.test'
const MAX = 'max@example.test'
const as = (email) => ({ ...H, 'x-account': email })
let server, base

before(async () => {
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  for (const email of [ERIKA, MAX]) {
    const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({
      email, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x', smtpHost: '127.0.0.1', smtpPort: 1, smtpTls: false, smtpPass: 'x'
    }) })
    assert.equal(r.status, 200)
  }
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

const get = async (email) => (await fetch(`${base}/api/defaults`, { headers: as(email) })).json()
const put = (email, body) => fetch(`${base}/api/defaults`, { method: 'PUT', headers: as(email), body: JSON.stringify(body) })

test('default calendar and address book start empty and are kept per account', async () => {
  assert.deepEqual(await get(ERIKA), { calendar: '', addressBook: '' })
  assert.equal((await put(ERIKA, { calendar: '/dav/erika/work/' })).status, 200)
  assert.equal((await put(ERIKA, { addressBook: '/dav/erika/contacts/' })).status, 200)
  assert.equal((await put(MAX, { calendar: '/dav/max/home/' })).status, 200)
  assert.deepEqual(await get(ERIKA), { calendar: '/dav/erika/work/', addressBook: '/dav/erika/contacts/' })
  assert.deepEqual(await get(MAX), { calendar: '/dav/max/home/', addressBook: '' })
  assert.equal((await put(ERIKA, { calendar: '' })).status, 200)
  assert.deepEqual(await get(ERIKA), { calendar: '', addressBook: '/dav/erika/contacts/' })
})

test('only strings up to 1024 characters for the two known names are accepted', async () => {
  for (const body of [{}, { calendar: 5 }, { calendar: null }, { addressBook: ['x'] }, { calendar: 'x'.repeat(1025) }, { colour: 'red' }]) {
    assert.equal((await put(ERIKA, body)).status, 400, JSON.stringify(body).slice(0, 60))
  }
  assert.equal((await put(ERIKA, { calendar: 'x'.repeat(1024) })).status, 200)
  assert.equal((await fetch(`${base}/api/defaults`, { headers: as('nobody@example.test') })).status, 404)
})

test('defaults of a removed account are dropped', async () => {
  await put(MAX, { calendar: '/dav/max/home/' })
  assert.equal((await fetch(`${base}/api/accounts/${encodeURIComponent(MAX)}`, { method: 'DELETE', headers: H })).status, 200)
  await put(ERIKA, { calendar: '/dav/erika/work/' })
  const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'ui-state.json'), 'utf8')).collectionDefaults
  assert.deepEqual(Object.keys(saved).length, 1)
})
