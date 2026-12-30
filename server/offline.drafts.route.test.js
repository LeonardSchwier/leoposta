import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offdraft-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offdraft-'))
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

const save = async (body) => {
  const r = await fetch(`${base}/api/drafts`, { method: 'POST', headers: H, body: JSON.stringify(body) })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const inStore = (fn) => { const s = openStore(DIR); try { return fn(s) } finally { s.close() } }

before(async () => {
  state.accounts = [{ id: 'acct-test', name: 'Tester', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable mail server is still the error it was for Save Draft', async () => {
  const r = await save({ to: ['a@example.test'], subject: 'S', body: 'b' })
  assert.equal(r.status, 500)
})

test('with a copy and an unreachable server Save Draft is queued and carries the whole draft', async () => {
  inStore((s) => {
    s.setFolder('INBOX', { delimiter: '/', uidvalidity: 1 })
    s.setFolder('Drafts', { delimiter: '/', specialUse: '\\Drafts', uidvalidity: 2 })
  })
  const r = await save({ to: ['a@example.test'], subject: 'Plan A', body: 'half-written thoughts', replaceUid: 3, attachments: [{ filename: 'n.txt', content: Buffer.from('attached').toString('base64'), contentType: 'text/plain' }] })
  assert.deepEqual(r.body, { success: true, queued: true, folder: 'Drafts' })
  inStore((s) => {
    const [op] = s.pending()
    assert.equal(op.kind, 'draft-save')
    assert.equal(op.payload.replaceUid, 3)
    const text = Buffer.from(op.payload.source, 'base64').toString()
    assert.match(text, /Subject: Plan A/)
    assert.match(text, /half-written thoughts/)
    assert.match(text, /n\.txt/)
  })
})

test('an invalid replaceUid is refused and not queued', async () => {
  assert.equal((await save({ subject: 'x', replaceUid: 'abc' })).status, 400)
  inStore((s) => assert.equal(s.pending().length, 1))
})

test('discard by save ID settles only the requested offline draft', async () => {
  const saveId = 'take-back-00000001'
  const result = await save({ saveId, subject: 'Withdrawn', body: 'Original' })
  assert.equal(result.body.queued, true)
  const response = await fetch(base + '/api/drafts/by-save/' + saveId, { method: 'DELETE', headers: H })
  assert.equal(response.status, 200)
  inStore((store) => {
    const ops = store.pending()
    assert.equal(ops.length, 2)
    assert.equal(ops[0].payload.replaceUid, 3)
    assert.equal(ops.at(-1).kind, 'draft-discard')
    assert.equal(ops.at(-1).payload.saveId, saveId)
  })
})
