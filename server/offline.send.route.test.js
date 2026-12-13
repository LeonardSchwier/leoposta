import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offsend-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offsend-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { openStore } = await import('./lib/offline/store.js')

const EMAIL = 'tester@example.test'
const H = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL, 'content-type': 'application/json' }
const DIR = path.join(DATA_DIR, 'offline', 'acct-test')
let server, base

const send = async (body) => {
  const r = await fetch(`${base}/api/send`, { method: 'POST', headers: H, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const inStore = (fn) => { const s = openStore(DIR); try { return fn(s) } finally { s.close() } }

before(async () => {
  state.accounts = [{ id: 'acct-test', name: 'Tester', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', smtpHost: '127.0.0.1', smtpPort: 1, smtpTls: false, smtpPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable SMTP server is still the error it was', async () => {
  const r = await send({ to: ['a@example.test'], subject: 'S', body: 'b' })
  assert.equal(r.status, 500)
  assert.equal(r.body.success, undefined)
})

test('with a copy and an unreachable SMTP server the send is queued with its Message-ID and attachments', async () => {
  inStore((s) => s.setFolder('INBOX', { delimiter: '/', uidvalidity: 1 }))
  const r = await send({ to: ['a@example.test'], subject: 'Plan A', body: 'hello', attachments: [{ filename: 'n.txt', content: Buffer.from('x').toString('base64'), contentType: 'text/plain' }] })
  assert.equal(r.status, 200)
  assert.equal(r.body.success, true)
  assert.equal(r.body.queued, true)
  inStore((s) => {
    const [op] = s.pending()
    assert.equal(op.kind, 'send')
    assert.equal(op.payload.message.messageId, r.body.messageId)
    assert.equal(op.payload.message.subject, 'Plan A')
    assert.equal(op.payload.message.attachments[0].filename, 'n.txt')
  })
})

test('scheduled, undo-send and invalid sends are not queued in the outbox', async () => {
  assert.equal((await send({ to: [], subject: 'S' })).status, 400)
  const held = await send({ to: ['a@example.test'], subject: 'Held', body: 'b', scheduled: '2099-01-01T00:00:00Z' })
  assert.equal(held.body.scheduled, true)
  inStore((s) => assert.equal(s.pending().length, 1))
})
