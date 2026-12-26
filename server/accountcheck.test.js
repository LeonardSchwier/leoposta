import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'accountcheck-token-0123456789abcdef'
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-accountcheck-'))
process.env.LEOPOSTA_VERIFY_TIMEOUT_MS = '2000'

const { createApp } = await import('./index.js')
const json = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
const CLOSED = 1
let server, base

before(async () => {
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  const body = { email: 'erika@example.test', imapHost: '127.0.0.1', imapPort: CLOSED, imapTls: false, imapPass: 'p', smtpHost: '127.0.0.1', smtpPort: CLOSED, smtpTls: false, smtpPass: 'p' }
  const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: json, body: JSON.stringify(body) })
  assert.equal(r.status, 200)
})
after(() => server.close())

const check = (email) => fetch(`${base}/api/accounts/${encodeURIComponent(email)}/check`, { method: 'POST', headers: json })

test('a failing sign-in is a result with the part that failed, not an error', async () => {
  const r = await check('erika@example.test')
  assert.equal(r.status, 200)
  const body = await r.json()
  assert.equal(body.ok, false)
  assert.equal(body.field, 'imap')
  assert.match(body.error, /connection refused/)
})

test('an unknown account is 404, and the check is limited to 20 a minute', async () => {
  assert.equal((await check('nobody@example.test')).status, 404)
  const codes = []
  for (let i = 0; i < 19; i++) codes.push((await check('nobody@example.test')).status)
  assert.equal(codes.at(-1), 429)
})

test('a closed outgoing port reads as a refused connection', async () => {
  const { verifyAccount } = await import('./lib/imap.js')
  const acct = { imapHost: '127.0.0.1', imapPort: CLOSED, smtpHost: '127.0.0.1', smtpPort: CLOSED, smtpTls: false, email: 'erika@example.test', smtpPass: 'p' }
  const imap = () => ({ connect: async () => {}, logout: async () => {}, close: () => {} })
  await assert.rejects(verifyAccount(acct, { makeImap: imap }), (e) => e.field === 'smtp' && /connection refused/.test(e.message))
})
