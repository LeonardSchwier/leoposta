import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offline-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offroute-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { pause } = await import('./lib/timers.js')
const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
let server, base

before(async () => {
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({
    email: 'erika@example.test', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'secret-pass', smtpHost: '127.0.0.1', smtpPort: 1, smtpTls: false, smtpPass: 'x' }) })
  assert.equal(r.status, 200)
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('status needs the token and never contains credentials', async () => {
  assert.equal((await fetch(`${base}/api/offline/status`)).status, 401)
  const res = await fetch(`${base}/api/offline/status`, { headers: H })
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.accounts[0].email, 'erika@example.test')
  assert.doesNotMatch(JSON.stringify(body), /secret-pass/)
  assert.equal(body.accounts[0].messageLimit, 100 * 1024 * 1024)
  assert.deepEqual(body.accounts[0].usage, { mail: 0, index: 0, dav: 0, total: 0, estimate: 0, tooLarge: 0, folders: [] })
})

test('sync without a body uses the account of the request', async () => {
  const r = await fetch(`${base}/api/offline/sync`, { method: 'POST', headers: { ...H, 'x-account': 'erika@example.test' }, body: '{}' })
  assert.equal(r.status, 202)
})

test('sync needs an address; an unreachable server ends in a readable error state, not a crash', async () => {
  assert.equal((await fetch(`${base}/api/offline/sync`, { method: 'POST', headers: H, body: '{}' })).status, 400)
  const r = await fetch(`${base}/api/offline/sync`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'erika@example.test' }) })
  assert.equal(r.status, 202)
  let s
  for (let i = 0; i < 50; i++) {
    s = (await (await fetch(`${base}/api/offline/status`, { headers: H })).json()).accounts[0]
    if (s.state === 'error') break
    await pause(100)
  }
  assert.equal(s.state, 'error')
  assert.ok(s.error.length > 0)
})

test('failed changes are dismissed through the API; an unknown account is refused', async () => {
  const none = await fetch(`${base}/api/offline/dismiss-failed`, { method: 'POST', headers: H, body: '{}' })
  assert.equal(none.status, 400)
  const unknown = await fetch(`${base}/api/offline/dismiss-failed`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'nobody@example.test' }) })
  assert.equal(unknown.status, 404)
  const ok = await fetch(`${base}/api/offline/dismiss-failed`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'erika@example.test' }) })
  assert.equal(ok.status, 200)
  assert.deepEqual(await ok.json(), { dismissed: 0 })
})

test('the event stream sends the status at once and again when a run happens', async () => {
  const ac = new AbortController()
  const res = await fetch(`${base}/api/offline/events`, { headers: H, signal: ac.signal })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/event-stream/)
  const reader = res.body.getReader()
  const read = async () => new TextDecoder().decode((await reader.read()).value)
  const first = await read()
  assert.match(first, /^data: \{"accounts":\[/)
  await fetch(`${base}/api/offline/sync`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'erika@example.test' }) })
  const next = await read()
  assert.match(next, /^data: \{"accounts":\[/)
  ac.abort()
})

test('the event stream needs the token', async () => {
  assert.equal((await fetch(`${base}/api/offline/events`)).status, 401)
  assert.equal((await fetch(`${base}/api/offline/events?token=${TOKEN}`)).status, 401)
})

test('pause needs an address and a boolean, refuses unknown accounts, and shows in the status', async () => {
  const post = (body) => fetch(`${base}/api/offline/pause`, { method: 'POST', headers: H, body: JSON.stringify(body) })
  assert.equal((await post({ paused: true })).status, 400)
  assert.equal((await post({ email: 'erika@example.test' })).status, 400)
  assert.equal((await post({ email: 'erika@example.test', paused: 'yes' })).status, 400)
  assert.equal((await post({ email: 'nobody@example.test', paused: true })).status, 404)
  const on = await post({ email: 'erika@example.test', paused: true })
  assert.equal(on.status, 200)
  assert.deepEqual(await on.json(), { paused: true })
  const s = (await (await fetch(`${base}/api/offline/status`, { headers: H })).json()).accounts[0]
  assert.equal(s.paused, 'user')
  assert.equal((await post({ email: 'erika@example.test', paused: false })).status, 200)
})

test('removing the account removes its local copy', async () => {
  const dir = path.join(DATA_DIR, 'offline')
  assert.ok(fs.readdirSync(dir).length >= 1)
  const r = await fetch(`${base}/api/accounts/erika@example.test`, { method: 'DELETE', headers: H })
  assert.equal(r.status, 200)
  assert.deepEqual(fs.readdirSync(dir), [])
})
