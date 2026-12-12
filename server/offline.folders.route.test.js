import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offfolder-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offfolder-'))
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

const call = async (method, p, body) => {
  const r = await fetch(`${base}${p}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const inStore = (fn) => { const s = openStore(DIR); try { return fn(s) } finally { s.close() } }
const names = () => inStore((s) => s.folders().map((f) => f.path))

before(async () => {
  state.accounts = [{ id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable mail server is still the error it was for folder changes', async () => {
  assert.equal((await call('POST', '/api/folder', { name: 'Taxes' })).status, 500)
  assert.equal((await call('DELETE', '/api/folder?path=Taxes')).status, 500)
})

test('with a copy and an unreachable server create, rename and delete change the copy and wait in the outbox', async () => {
  inStore((s) => {
    s.setFolder('INBOX', { delimiter: '/', uidvalidity: 1 })
    s.setFolder('Work', { delimiter: '/', uidvalidity: 2 })
    s.setFolder('Work/Old', { delimiter: '/', uidvalidity: 3 })
    s.putMessages('Work/Old', [{ uid: 1, flags: [], date: '2024-01-01T00:00:00Z', size: 1, subject: 'Hello' }])
  })
  const made = await call('POST', '/api/folder', { name: 'Taxes' })
  assert.deepEqual(made.body, { success: true, queued: true, path: 'Taxes' })
  const sub = await call('POST', '/api/folder', { name: 'Q1', parentId: 'Taxes' })
  assert.equal(sub.body.path, 'Taxes/Q1')
  const renamed = await call('POST', '/api/folder/rename', { from: 'Work', name: 'Jobs' })
  assert.deepEqual(renamed.body, { success: true, queued: true, path: 'Jobs' })
  assert.deepEqual(await names(), ['INBOX', 'Jobs', 'Jobs/Old', 'Taxes', 'Taxes/Q1'])
  const list = await call('GET', '/api/folders')
  assert.deepEqual(list.body.folders.map((f) => [f.id, f.exists]).filter(([id]) => id === 'Jobs/Old'), [['Jobs/Old', 1]])
  const gone = await call('DELETE', '/api/folder?path=Taxes')
  assert.equal(gone.body.queued, true)
  assert.deepEqual(await names(), ['INBOX', 'Jobs', 'Jobs/Old'])
  inStore((s) => assert.deepEqual(s.pending().map((o) => [o.kind, o.folder]), [
    ['folder-create', 'Taxes'], ['folder-create', 'Taxes/Q1'], ['folder-rename', 'Jobs'], ['folder-delete', 'Taxes'],
  ]))
})

test('changes that cannot apply to the copy are not queued', async () => {
  assert.equal((await call('POST', '/api/folder', { name: 'Jobs' })).status, 500)
  assert.equal((await call('POST', '/api/folder/rename', { from: 'Nope', name: 'X' })).status, 500)
  assert.equal((await call('POST', '/api/folder/rename', { from: 'INBOX', name: 'X' })).status, 500)
  assert.equal((await call('DELETE', '/api/folder?path=INBOX')).status, 400)
  assert.equal((await call('POST', '/api/folder', { name: 'Child', parentId: 'Missing' })).status, 500)
  inStore((s) => assert.equal(s.pending().length, 4))
})
