import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import * as openpgp from 'openpgp'

// Isolate state: data files go to a temp dir, token is fixed. These env vars
// must be set before server/index.js is imported (it reads them at load).
const TOKEN = 'test-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-test-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

// Fake DAV upstream: bind a real http server on 127.0.0.1:0, read its port,
// and give the test accounts a davUrl pointing at it. The fake records the last path + Authorization header it
// saw, which is what the DAV-account-resolution test asserts on.
let davLastPath = null
let davLastAuth = null
const fakeDav = http.createServer((req, res) => {
  davLastPath = req.url
  davLastAuth = req.headers['authorization'] || ''
  res.writeHead(200, { 'content-type': 'application/xml' })
  res.end('<?xml version="1.0"?><multistatus xmlns="DAV:"/ >')
})
await new Promise((resolve, reject) => {
  fakeDav.once('error', reject)
  fakeDav.listen(0, '127.0.0.1', () => resolve())
})
const davBase = `http://127.0.0.1:${fakeDav.address().port}`

const { createApp, processPgp: processFor } = await import('./index.js')
const { state: appState } = await import('./lib/state.js')

// PGP keys belong to an account: the PGP tests run against this one (added
// for the test only, so the other tests see the accounts they expect).
const PGP_ACCT = { id: 'acct-pgp-test', email: 'pgp@example.com' }
const processPgp = (input) => processFor(input, PGP_ACCT)
async function withPgpAccount(fn) {
  appState.accounts.push(PGP_ACCT)
  try { await fn() } finally { appState.accounts = appState.accounts.filter(a => a !== PGP_ACCT) }
}

let server
let base
const authed = { 'x-leoposta-token': TOKEN }

before(async () => {
  await new Promise((resolve) => {
    server = createApp().listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()))
  await new Promise((resolve, reject) => fakeDav.close((e) => e ? reject(e) : resolve()))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('createApp() returns an Express app with a request handler', () => {
  const app = createApp()
  assert.equal(typeof app, 'function')
  assert.equal(typeof app.handle, 'function')
  assert.equal(typeof app.listen, 'function')
})

test('GET /api/account with the right token responds 200 JSON', async () => {
  const res = await fetch(`${base}/api/account`, { headers: authed })
  assert.equal(res.status, 200)
  assert.equal(typeof (await res.json()), 'object')
})

test('no token header gives 401', async () => {
  const res = await fetch(`${base}/api/account`)
  assert.equal(res.status, 401)
  assert.deepEqual(await res.json(), { error: 'unauthorized' })
})

test('wrong token gives 401', async () => {
  const res = await fetch(`${base}/api/account`, { headers: { 'x-leoposta-token': 'nope' } })
  assert.equal(res.status, 401)
  const res2 = await fetch(`${base}/api/account`, { headers: { 'x-leoposta-token': TOKEN + 'x' } })
  assert.equal(res2.status, 401)
})

test('GET /api/status needs the token because it lists account addresses', async () => {
  const open = await fetch(`${base}/api/status`)
  assert.equal(open.status, 401)
  assert.deepEqual(await open.json(), { error: 'unauthorized' })
  const ok = await fetch(`${base}/api/status`, { headers: authed })
  assert.equal(ok.status, 200)
  const body = await ok.json()
  assert.equal(typeof body.connected, 'boolean')
  assert.ok(Array.isArray(body.accounts))
})

test('GET /api/health is open without a header', async () => {
  const res = await fetch(`${base}/api/health`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true })
})

test('?token= works only for the idle stream (EventSource cannot set headers)', async () => {
  const bad = await fetch(`${base}/api/account?token=${TOKEN}`)
  assert.equal(bad.status, 401)
  // Attachments are fetched with the header now; a token in their URL is refused.
  const att = await fetch(`${base}/api/message/1/attachment/2?token=${TOKEN}`)
  assert.equal(att.status, 401)
  const idle = await fetch(`${base}/api/idle?token=${TOKEN}`, { signal: AbortSignal.timeout(500) }).catch((e) => e)
  // Not rejected by the token check: it either answered or was still streaming when we gave up.
  assert.ok(idle instanceof Error || idle.status !== 401)
})

test('body limits: 2 MB JSON to /api/account gives 413, 1 KB does not', async () => {
  const big = await fetch(`${base}/api/account`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) })
  })
  assert.equal(big.status, 413)
  assert.deepEqual(await big.json(), { error: 'too_large' })
  const small = await fetch(`${base}/api/account`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ pad: 'x'.repeat(1024) })
  })
  assert.notEqual(small.status, 413)
})

test('/api/send accepts bodies larger than the 1 MB default', async () => {
  const res = await fetch(`${base}/api/send`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024) })
  })
  assert.notEqual(res.status, 413)
})

test('/api/send without a JSON body answers 400, not a destructuring crash', async () => {
  const res = await fetch(`${base}/api/send`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json, application/json' },
    body: JSON.stringify({ to: 'a@example.com' })
  })
  assert.equal(res.status, 400)
  const data = await res.json()
  assert.doesNotMatch(data.error, /destructure/)
})

test('PGP: passphrase never persisted; locked until unlocked; wrong passphrase 401', () => withPgpAccount(async () => {
    const pass = 'correct horse'
    const { privateKey, publicKey } = await openpgp.generateKey({
      type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 't', email: 't@example.com' }], passphrase: pass, format: 'armored'
    })
    const armored = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: 'Content-Type: text/plain\r\n\r\nsecret body' }),
      encryptionKeys: await openpgp.readKey({ armoredKey: publicKey })
    })
    const json = { ...authed, 'x-account': PGP_ACCT.email, 'content-type': 'application/json' }
    const put = await fetch(`${base}/api/pgp`, { method: 'PUT', headers: json, body: JSON.stringify({ privateAsc: privateKey, passphrase: pass }) })
    assert.equal(put.status, 200)
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'pgp_passphrase.txt')), false)
    const st = await (await fetch(`${base}/api/pgp/status`, { headers: { ...authed, 'x-account': PGP_ACCT.email } })).json()
    assert.equal(st.hasPassphrase, true)

    // PUT with a passphrase must not unlock: lock first via a fresh lock call
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })
    let r = await processPgp(armored)
    assert.equal(r.decrypted, false)
    assert.equal(r.error, 'pgp_locked')

    const bad = await fetch(`${base}/api/pgp/unlock`, { method: 'POST', headers: json, body: JSON.stringify({ passphrase: 'nope' }) })
    assert.equal(bad.status, 401)
    r = await processPgp(armored)
    assert.equal(r.error, 'pgp_locked')

    const ok = await fetch(`${base}/api/pgp/unlock`, { method: 'POST', headers: json, body: JSON.stringify({ passphrase: pass }) })
    assert.equal(ok.status, 200)
    assert.deepEqual(await ok.json(), { ok: true })
    r = await processPgp(armored)
    assert.equal(r.decrypted, true)
    assert.match(r.text, /secret body/)
    assert.equal(fs.existsSync(path.join(DATA_DIR, 'pgp_passphrase.txt')), false)
}))

test('PGP: saving a passphrase-protected key makes it decryptable without a separate unlock', () => withPgpAccount(async () => {
    const pass = 'red horse saved'
    const { privateKey, publicKey } = await openpgp.generateKey({
      type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 't', email: 't2@example.com' }], passphrase: pass, format: 'armored'
    })
    const armored = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: 'Content-Type: text/plain\r\n\r\nsave-then-decrypt body' }),
      encryptionKeys: await openpgp.readKey({ armoredKey: publicKey })
    })
    const json = { ...authed, 'x-account': PGP_ACCT.email, 'content-type': 'application/json' }

    // Fresh lock state so the prior test's unlock doesn't hide the bug.
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })

    const put = await fetch(`${base}/api/pgp`, {
      method: 'PUT', headers: json,
      body: JSON.stringify({ privateAsc: privateKey, publicAsc: publicKey, passphrase: pass })
    })
    assert.equal(put.status, 200)

    // No /api/pgp/unlock call in between: decryption must already work.
    let r = await processPgp(armored)
    assert.equal(r.decrypted, true, `expected decrypted=true, got ${r.error}`)
    assert.match(r.text, /save-then-decrypt body/)

    // A wrong passphrase must NOT replace the working unlock: lock + try bad first.
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })
    const bad = await fetch(`${base}/api/pgp`, {
      method: 'PUT', headers: json,
      body: JSON.stringify({ privateAsc: privateKey, passphrase: 'definitely wrong' })
    })
    assert.equal(bad.status, 400)
    r = await processPgp(armored)
    assert.equal(r.decrypted, false)
}))

test('PGP: unlock rejects a wrong passphrase with 401', () => withPgpAccount(async () => {
    // Uses the key saved by the previous test (passphrase 'red horse saved').
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })
    const bad = await fetch(`${base}/api/pgp/unlock`, {
      method: 'POST',
      headers: { ...authed, 'x-account': PGP_ACCT.email, 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase: 'definitely wrong' })
    })
    assert.equal(bad.status, 401)
    const st = await (await fetch(`${base}/api/pgp/status`, { headers: { ...authed, 'x-account': PGP_ACCT.email } })).json()
    assert.equal(st.unlocked, false)
}))

test('PGP: nested (double-encrypted) messages are decrypted recursively', () => withPgpAccount(async () => {
    const pass = 'nest pass 123'
    const { privateKey, publicKey } = await openpgp.generateKey({
      type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'n', email: PGP_ACCT.email }], passphrase: pass, format: 'armored'
    })
    const json = { ...authed, 'x-account': PGP_ACCT.email, 'content-type': 'application/json' }
    const put = await fetch(`${base}/api/pgp`, { method: 'PUT', headers: json, body: JSON.stringify({ privateAsc: privateKey, passphrase: pass }) })
    assert.equal(put.status, 200)
    const pub = await openpgp.readKey({ armoredKey: publicKey })

    // Inner layer: a normal encrypted message.
    const innerArmored = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: 'Content-Type: text/plain\r\n\r\ndeep secret body' }),
      encryptionKeys: pub
    })
    // Outer layer: encrypts the inner armored text (double encryption, as
    // produced by some E2EE forwarders).
    const outerArmored = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: innerArmored }),
      encryptionKeys: pub
    })

    const r = await processPgp(outerArmored)
    assert.equal(r.decrypted, true, `expected decrypted=true, got error: ${r.error}`)
    assert.match(r.text, /deep secret body/)
    assert.doesNotMatch(r.text, /BEGIN PGP MESSAGE/)
}))

test('scheduled send with attachments persists the attachments on disk', async () => {
  await fetch(`${base}/api/account`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: 'a@example.com', imapHost: 'localhost', imapUser: 'a', imapPass: 'p',
      smtpHost: 'localhost', smtpUser: 'a', smtpPass: 'p'
    })
  })
  const b64 = Buffer.from('payload-bytes').toString('base64')
  const res = await fetch(`${base}/api/send`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({
      to: ['r@example.com'],
      subject: 's',
      body: 'b',
      scheduled: new Date(Date.now() + 3600 * 1000).toISOString(),
      attachments: [{ filename: 'note.txt', content: b64, contentType: 'text/plain' }]
    })
  })
  const data = await res.json()
  assert.equal(data.success, true)
  assert.equal(data.scheduled, true)
  const raw = fs.readFileSync(path.join(DATA_DIR, 'scheduled.json'), 'utf-8')
  const parsed = JSON.parse(raw)
  const last = parsed[parsed.length - 1]
  assert.ok(Array.isArray(last.attachments), 'attachments persisted to scheduled.json')
  assert.equal(last.attachments.length, 1)
  assert.equal(last.attachments[0].filename, 'note.txt')
  assert.equal(last.attachments[0].content, b64)
  assert.equal(last.attachments[0].contentType, 'text/plain')
})

// The offline outbox (src/lib/offlineQueue.ts) sends each queued mail with the
// x-account of the account it was written under. That only protects the user if
// the server sends from exactly that account, and refuses an account that no
// longer exists instead of falling back to another one.
test('/api/send uses the account named by x-account and refuses an unknown one', async () => {
  const other = { id: 'acct-outbox-b', email: 'outbox-b@example.com', name: 'Outbox B', smtpHost: 'localhost', smtpUser: 'b', smtpPass: 'p' }
  appState.accounts.push(other)
  try {
    const send = (account) => fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { ...authed, 'x-account': account, 'content-type': 'application/json' },
      body: JSON.stringify({ to: ['r@example.com'], subject: 'outbox', body: 'b', scheduled: new Date(Date.now() + 3600 * 1000).toISOString() })
    })
    const before = appState.scheduledMessages.length
    const ok = await send(other.email)
    assert.equal((await ok.json()).success, true)
    const last = appState.scheduledMessages[appState.scheduledMessages.length - 1]
    assert.match(JSON.stringify(last.from), /outbox-b@example\.com/)
    assert.equal(last.accountId, other.email, 'the scheduler will send it from that account')
    assert.equal(appState.scheduledMessages.length, before + 1)

    const gone = await send('removed@example.com')
    assert.equal(gone.status, 400)
    assert.equal((await gone.json()).error, 'No account configured')
    assert.equal(appState.scheduledMessages.length, before + 1, 'nothing was queued for the unknown account')
  } finally {
    appState.accounts = appState.accounts.filter(a => a !== other)
    appState.scheduledMessages = appState.scheduledMessages.filter(m => m.subject !== 'outbox')
  }
})

// An address with a character above U+00FF cannot travel in a header as written (the browser
// throws before sending), so the client sends `u8:` + encodeURIComponent(email). Over real
// HTTP, the server must send as that account, and still refuse an unknown or damaged one.
test('/api/send accepts the encoded x-account of an internationalised address', async () => {
  const idn = { id: 'acct-idn', email: 'erika@пример.test', name: 'Erika IDN', smtpHost: 'localhost', smtpUser: 'e', smtpPass: 'p' }
  appState.accounts.push(idn)
  try {
    const send = (account) => fetch(`${base}/api/send`, {
      method: 'POST',
      headers: { ...authed, 'x-account': account, 'content-type': 'application/json' },
      body: JSON.stringify({ to: ['r@example.com'], subject: 'idn-outbox', body: 'b', scheduled: new Date(Date.now() + 3600 * 1000).toISOString() })
    })
    const before = appState.scheduledMessages.length
    const ok = await send('u8:' + encodeURIComponent(idn.email))
    assert.equal(ok.status, 200)
    assert.equal((await ok.json()).success, true)
    const last = appState.scheduledMessages[appState.scheduledMessages.length - 1]
    assert.equal(last.accountId, idn.email, 'queued for the scheduler under the real address, not the first account')
    assert.equal(appState.scheduledMessages.length, before + 1)

    for (const bad of ['u8:' + encodeURIComponent('gone@пример.test'), 'u8:%E0%A4%A']) {
      const res = await send(bad)
      assert.equal(res.status, 400, bad)
      assert.equal((await res.json()).error, 'No account configured')
    }
    assert.equal(appState.scheduledMessages.length, before + 1, 'nothing was queued for an unknown or damaged account')
  } finally {
    appState.accounts = appState.accounts.filter(a => a !== idn)
    appState.scheduledMessages = appState.scheduledMessages.filter(m => m.subject !== 'idn-outbox')
  }
})

test('credentials: env passwords override and are never written to account.json', async () => {
  process.env.LEOPOSTA_IMAP_PASS = 'envsecret-imap'
  try {
    const res = await fetch(`${base}/api/account`, {
      method: 'POST',
      headers: { ...authed, 'content-type': 'application/json' },
      body: JSON.stringify({
        email: 'a@example.com', imapHost: 'localhost', imapUser: 'a', imapPass: 'filepass',
        smtpHost: 'localhost', smtpUser: 'a', smtpPass: 'smtpfilepass'
      })
    })
    assert.equal(res.status, 200)
    const raw = fs.readFileSync(path.join(DATA_DIR, 'accounts.json'), 'utf-8')
    assert.ok(!raw.includes('envsecret-imap'))
    assert.ok(!raw.includes('"imapPass"'), 'env-sourced imapPass omitted')
    assert.ok(raw.includes('smtpfilepass'), 'non-env smtpPass still stored')
  } finally {
    delete process.env.LEOPOSTA_IMAP_PASS
  }
})

test('DAV (calendar + contacts) routes follow the x-account header, not accounts[0]', async () => {
  // Two distinct accounts; the request names them via x-account. If the
  // route ignores x-account and uses state.accounts[0], the DAV upstream
  // will see user-a / a's credentials instead of user-b — that's the RED.
  const postAcct = (email, imapUser) => fetch(`${base}/api/account`, {
    method: 'POST',
    headers: { ...authed, 'content-type': 'application/json' },
    body: JSON.stringify({
      email, imapHost: 'localhost', imapUser, imapPass: 'p',
      smtpHost: 'localhost', smtpUser: imapUser, smtpPass: 'p',
      davUrl: `${davBase}/dav/${imapUser}/`
    })
  })
  const a = await postAcct('a@example.com', 'user-a')
  const b = await postAcct('b@example.com', 'user-b')
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  const authA = 'Basic ' + Buffer.from('user-a:p').toString('base64')
  const authB = 'Basic ' + Buffer.from('user-b:p').toString('base64')

  // Calendar: default (no x-account) → first account
  davLastPath = null; davLastAuth = null
  const calDefault = await fetch(`${base}/api/calendar/calendars`, { headers: authed })
  assert.equal(calDefault.status, 200)
  assert.match(davLastPath, /\/dav\/user-a/, `default path should be user-a, got ${davLastPath}`)
  assert.equal(davLastAuth, authA, `default auth should be user-a, got ${davLastAuth}`)

  // Calendar: x-account → second account
  davLastPath = null; davLastAuth = null
  const calB = await fetch(`${base}/api/calendar/calendars`, { headers: { ...authed, 'x-account': 'b@example.com' } })
  assert.equal(calB.status, 200)
  assert.match(davLastPath, /\/dav\/user-b/, `x-account path should be user-b, got ${davLastPath}`)
  assert.equal(davLastAuth, authB, `x-account auth should be user-b, got ${davLastAuth}`)

  // CardDAV: x-account → second account
  davLastPath = null; davLastAuth = null
  const contactsB = await fetch(`${base}/api/contacts/calendars`, { headers: { ...authed, 'x-account': 'b@example.com' } })
  assert.equal(contactsB.status, 200)
  assert.match(davLastPath, /\/dav\/user-b/, `contacts x-account path should be user-b, got ${davLastPath}`)
  assert.equal(davLastAuth, authB, `contacts x-account auth should be user-b, got ${davLastAuth}`)
})

test('DAV: an account without davUrl gets configured:false and no request leaves the server (no placeholder host)', async () => {
  const { state } = await import('./lib/state.js')
  const saved = state.accounts
  state.accounts = [{ id: 'acct-nodav', email: 'nodav@example.com', imapHost: 'localhost', imapUser: 'nodav', imapPass: 'secret-imap' }]
  try {
    davLastPath = null
    const cal = await fetch(`${base}/api/calendar/calendars`, { headers: authed })
    assert.equal(cal.status, 200)
    assert.deepEqual(await cal.json(), { configured: false, calendars: [] })
    const books = await fetch(`${base}/api/contacts/calendars`, { headers: authed })
    assert.equal(books.status, 200)
    assert.deepEqual(await books.json(), { configured: false, addressBooks: [] })
    const ev = await fetch(`${base}/api/calendar/events?calendar=/x/`, { headers: authed })
    assert.equal(ev.status, 409)
    assert.equal((await ev.json()).code, 'dav_not_configured')
    assert.equal(davLastPath, null, 'nothing was sent to any DAV server')
  } finally { state.accounts = saved }
})

test('DAV: with no account at all the list routes answer 200 configured:false (first run makes no failing calls)', async () => {
  const { state } = await import('./lib/state.js')
  const saved = state.accounts
  state.accounts = []
  try {
    for (const p of ['/api/calendar/calendars', '/api/contacts/calendars']) {
      const r = await fetch(`${base}${p}`, { headers: authed })
      assert.equal(r.status, 200, p)
      assert.equal((await r.json()).configured, false)
    }
  } finally { state.accounts = saved }
})

test('DAV: an unreachable DAV server is a 502 with a message naming the host, not a raw 500', async () => {
  const { state } = await import('./lib/state.js')
  const saved = state.accounts
  const dead = http.createServer()
  await new Promise(r => dead.listen(0, '127.0.0.1', r))
  const port = dead.address().port
  await new Promise(r => dead.close(r))
  state.accounts = [{ id: 'acct-dead', email: 'dead@example.com', imapUser: 'd', imapPass: 'p', davUrl: `http://127.0.0.1:${port}/dav/d/` }]
  try {
    const r = await fetch(`${base}/api/calendar/calendars`, { headers: authed })
    assert.equal(r.status, 502)
    const body = await r.json()
    assert.equal(body.code, 'dav_unreachable')
    assert.match(body.error, new RegExp(`127\\.0\\.0\\.1:${port}`))
  } finally { state.accounts = saved }
})

test('PGP: repeated wrong passphrases lock /api/pgp/unlock with 429 and Retry-After, even for the right one', () => withPgpAccount(async () => {
    const json = { ...authed, 'x-account': PGP_ACCT.email, 'content-type': 'application/json' }
    const pass = 'throttle-pass-1'
    const { privateKey } = await openpgp.generateKey({
      type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'T', email: 't@example.com' }], passphrase: pass, format: 'armored'
    })
    const put = await fetch(`${base}/api/pgp`, { method: 'PUT', headers: json, body: JSON.stringify({ privateAsc: privateKey, passphrase: pass }) })
    assert.equal(put.status, 200)
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })
    const unlock = (passphrase) => fetch(`${base}/api/pgp/unlock`, { method: 'POST', headers: json, body: JSON.stringify({ passphrase }) })

    // A success resets the counter, so earlier tests in this file cannot count.
    assert.equal((await unlock(pass)).status, 200)
    await fetch(`${base}/api/pgp/lock`, { method: 'POST', headers: { ...authed, 'x-account': PGP_ACCT.email } })

    for (let i = 0; i < 5; i++) assert.equal((await unlock('wrong-' + i)).status, 401)
    const blocked = await unlock('wrong-again')
    assert.equal(blocked.status, 429)
    assert.deepEqual(await blocked.json(), { error: 'too_many_attempts' })
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)

    const right = await unlock(pass)
    assert.equal(right.status, 429, 'the correct passphrase must not get through while locked out')
    const st = await (await fetch(`${base}/api/pgp/status`, { headers: { ...authed, 'x-account': PGP_ACCT.email } })).json()
    assert.equal(st.unlocked, false)
}))
