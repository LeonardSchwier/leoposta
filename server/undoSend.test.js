import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SMTPServer } from 'smtp-server'

const TOKEN = 'undo-send-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-undosend-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { undoTimers, processScheduledMessages } = await import('./routes/send.js')
const { pause } = await import('./lib/timers.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
const ERIKA = 'erika@example.test'
const MAX = 'max@example.test'
const as = (email) => ({ ...H, 'x-account': email })
let server, base, smtp
const received = []
let armed = []

before(async () => {
  smtp = new SMTPServer({
    secure: false, authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(_a, _s, cb) { cb(null, { user: 'x' }) },
    onData(stream, session, cb) {
      let raw = ''
      stream.on('data', (c) => { raw += c })
      stream.on('end', () => { received.push({ to: session.envelope.rcptTo.map((r) => r.address), raw }); cb() })
    }
  })
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r))
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  for (const email of [ERIKA, MAX]) {
    const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({
      email, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x',
      smtpHost: '127.0.0.1', smtpPort: smtp.server.address().port, smtpTls: false, smtpPass: 'x'
    }) })
    assert.equal(r.status, 200)
  }
  undoTimers.set = (fn, ms) => { const t = { fn, ms }; armed.push(t); return t }
  undoTimers.clear = (t) => { armed = armed.filter((x) => x !== t) }
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => smtp.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => { state.scheduledMessages = []; received.length = 0; armed = [] })

const until = async (check, ms = 3000) => {
  const end = Date.now() + ms
  while (!check() && Date.now() < end) await pause(15)
  return check()
}
const settle = () => until(() => false, 300)
const send = (extra) => fetch(`${base}/api/send`, { method: 'POST', headers: as(ERIKA), body: JSON.stringify({ to: ['anna@example.test'], subject: 'Undo me', body: 'Text', ...extra }) })

test('preferences: Undo Send defaults to 30 s; only off, 5, 10, 20, 30 or 60 s are accepted', async () => {
  const get = async () => (await (await fetch(`${base}/api/preferences`, { headers: H })).json()).undoSendSeconds
  assert.equal(await get(), 30)
  for (const v of [0, 5, 60]) {
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ undoSendSeconds: v }) })).status, 200)
    assert.equal(await get(), v)
  }
  for (const v of [7, -1, 'x', 600]) {
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ undoSendSeconds: v }) })).status, 400, String(v))
  }
  assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ somethingElse: 1 }) })).status, 400)
  assert.equal(await get(), 60)
})

test('send with undoDelay: nothing goes out before the timer, the timer sends it exactly once', async () => {
  const r = await send({ undoDelay: 5 })
  const body = await r.json()
  assert.equal(r.status, 200)
  assert.match(body.scheduledId, /^[0-9a-f-]{36}$/)
  assert.ok(Math.abs(Date.parse(body.sendAt) - (Date.now() + 5000)) < 1500)
  assert.equal(armed.length, 1)
  assert.ok(armed[0].ms >= 5000 && armed[0].ms < 5300, String(armed[0].ms))
  const msg = state.scheduledMessages[0]
  assert.equal(msg.status, 'pending')
  assert.equal(msg.undo, true)
  assert.equal(received.length, 0)
  msg.scheduled = new Date(Date.now() - 1).toISOString()
  armed[0].fn()
  assert.ok(await until(() => received.length === 1))
  assert.deepEqual(received[0].to, ['anna@example.test'])
  assert.ok(await until(() => msg.status === 'sent'))
  processScheduledMessages()
  await settle()
  assert.equal(received.length, 1)
})

test('undoDelay must be a whole number of seconds from 1 to 120; signed or encrypted mail cannot be delayed', async () => {
  for (const undoDelay of [0, -3, 121, 2.5, 'x']) assert.equal((await send({ undoDelay })).status, 400, String(undoDelay))
  const pgp = await send({ undoDelay: 5, pgp: { sign: true } })
  assert.equal(pgp.status, 400)
  assert.equal((await pgp.json()).code, 'pgp_not_schedulable')
  assert.equal(state.scheduledMessages.length, 0)
  assert.equal(received.length, 0)
})

test('Undo (DELETE) before the time: the entry and its timer are gone, nothing is sent', async () => {
  const { scheduledId } = await (await send({ undoDelay: 5 })).json()
  const timer = armed[0]
  const r = await fetch(`${base}/api/scheduled/${scheduledId}`, { method: 'DELETE', headers: as(ERIKA) })
  assert.equal(r.status, 200)
  assert.equal(armed.length, 0, 'the timer is cleared')
  assert.equal(state.scheduledMessages.length, 0)
  timer.fn()
  await settle()
  assert.equal(received.length, 0)
})

test('Undo while the mail is already being sent is refused (409), so the app never claims an undo that did not happen', async () => {
  const { scheduledId } = await (await send({ undoDelay: 5 })).json()
  const msg = state.scheduledMessages[0]
  msg.scheduled = new Date(Date.now() - 1).toISOString()
  let finish
  processScheduledMessages(() => new Promise((r) => { finish = r }))
  const r = await fetch(`${base}/api/scheduled/${scheduledId}`, { method: 'DELETE', headers: as(ERIKA) })
  assert.equal(r.status, 409)
  assert.equal((await r.json()).code, 'already_sending')
  assert.equal(state.scheduledMessages.length, 1)
  finish({ messageId: '<x@example.test>' })
  assert.ok(await until(() => msg.status === 'sent'))
})

test('Send Now: sends at once and answers when it went out; unknown, foreign or already sent ids are refused', async () => {
  const { scheduledId } = await (await send({ undoDelay: 30 })).json()
  assert.equal((await fetch(`${base}/api/scheduled/${scheduledId}/send-now`, { method: 'POST', headers: as(MAX) })).status, 404)
  const r = await fetch(`${base}/api/scheduled/${scheduledId}/send-now`, { method: 'POST', headers: as(ERIKA) })
  assert.equal(r.status, 200)
  assert.equal((await r.json()).success, true)
  assert.equal(received.length, 1)
  assert.equal(state.scheduledMessages[0].status, 'sent')
  assert.equal(armed.length, 0, 'the timer is cleared')
  assert.equal((await fetch(`${base}/api/scheduled/${scheduledId}/send-now`, { method: 'POST', headers: as(ERIKA) })).status, 409)
  assert.equal((await fetch(`${base}/api/scheduled/nope/send-now`, { method: 'POST', headers: as(ERIKA) })).status, 404)
})

test('preferences: tracking protection, link protection, authentication warnings and the simplified view default on and only take true or false', async () => {
  const get = async () => (await (await fetch(`${base}/api/preferences`, { headers: H })).json())
  const before = await get()
  assert.equal(before.trackingProtection, true)
  assert.equal(before.linkProtection, true)
  assert.equal(before.authWarnings, true)
  assert.equal(before.safeView, true)
  assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ trackingProtection: false, linkProtection: false, authWarnings: false, safeView: false }) })).status, 200)
  const after = await get()
  assert.deepEqual([after.trackingProtection, after.linkProtection, after.authWarnings, after.safeView], [false, false, false, false])
  for (const v of ['no', 0, null, 1]) {
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ linkProtection: v }) })).status, 400, String(v))
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ authWarnings: v }) })).status, 400, String(v))
    assert.equal((await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ safeView: v }) })).status, 400, String(v))
  }
  await fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify({ trackingProtection: true, linkProtection: true, authWarnings: true, safeView: true }) })
})

test('preferences: downloads ask where to save by default; the remembered folder must be an absolute path', async () => {
  const get = async () => (await (await fetch(`${base}/api/preferences`, { headers: H })).json())
  const put = (body) => fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify(body) })
  const before = await get()
  assert.equal(before.downloadAsk, true)
  assert.equal(before.downloadDir, '')
  assert.equal((await put({ downloadAsk: false, downloadDir: '/srv/files/Invoices' })).status, 200)
  assert.deepEqual([(await get()).downloadAsk, (await get()).downloadDir], [false, '/srv/files/Invoices'])
  assert.equal((await put({ downloadDir: 'C:\\Users\\Erika\\Downloads' })).status, 200)
  for (const bad of ['relative/dir', '../up', 5, null, '/x\u0000y', '/' + 'a'.repeat(4096)]) {
    assert.equal((await put({ downloadDir: bad })).status, 400, JSON.stringify(bad).slice(0, 40))
  }
  assert.equal((await put({ downloadAsk: 'yes' })).status, 400)
  assert.equal((await put({ downloadAsk: true, downloadDir: '' })).status, 200)
})

test('preferences: the date and time format is automatic by default and only takes a listed locale', async () => {
  const get = async () => (await (await fetch(`${base}/api/preferences`, { headers: H })).json())
  const put = (body) => fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify(body) })
  assert.equal((await get()).dateLocale, 'auto')
  assert.equal((await put({ dateLocale: 'de-DE' })).status, 200)
  assert.equal((await get()).dateLocale, 'de-DE')
  for (const bad of ['de', 'xx-XX', '', 5, null, 'de-DE; x']) assert.equal((await put({ dateLocale: bad })).status, 400, String(bad))
  assert.equal((await put({ dateLocale: 'auto' })).status, 200)
})

test('preferences: spell check is on by default and the language is auto, German or English only', async () => {
  const get = async () => (await (await fetch(`${base}/api/preferences`, { headers: H })).json())
  const put = (body) => fetch(`${base}/api/preferences`, { method: 'PUT', headers: H, body: JSON.stringify(body) })
  const before = await get()
  assert.equal(before.spellcheck, true)
  assert.equal(before.spellLang, 'auto')
  assert.equal((await put({ spellcheck: false, spellLang: 'de' })).status, 200)
  assert.deepEqual([(await get()).spellcheck, (await get()).spellLang], [false, 'de'])
  assert.equal((await put({ spellLang: 'en' })).status, 200)
  for (const bad of ['fr', 'DE', '', 5, null]) assert.equal((await put({ spellLang: bad })).status, 400, String(bad))
  assert.equal((await put({ spellcheck: 1 })).status, 400)
  assert.equal((await put({ spellcheck: true, spellLang: 'auto' })).status, 200)
})

test('late Undo cannot remove a completed send and report success', async () => {
  const { scheduledId } = await (await send({ undoDelay: 30 })).json()
  const url = `${base}/api/scheduled/${scheduledId}`
  const headers = as(ERIKA)
  assert.equal((await fetch(url + '/send-now', { method: 'POST', headers })).status, 200)
  assert.equal((await fetch(url, { method: 'DELETE', headers })).status, 409)
  assert.equal(state.scheduledMessages[0].status, 'sent')
})
