import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offline-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offscope-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { createManager } = await import('./lib/offline/manager.js')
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

const post = (body) => fetch(`${base}/api/offline/scope`, { method: 'POST', headers: H, body: JSON.stringify(body) })
const status = async () => (await (await fetch(`${base}/api/offline/status`, { headers: H })).json()).accounts[0]

test('the status shows the default scope: everything, no folder skipped', async () => {
  assert.deepEqual((await status()).scope, { scope: 'all', skip: [] })
})

test('scope needs the token, an address, a known scope and a list of folder names; unknown accounts are refused', async () => {
  assert.equal((await fetch(`${base}/api/offline/scope`, { method: 'POST', body: '{}' })).status, 401)
  assert.equal((await post({ scope: '3m' })).status, 400)
  assert.equal((await post({ email: 'erika@example.test', scope: 'week' })).status, 400)
  assert.equal((await post({ email: 'erika@example.test', scope: 'all', skip: 'Archive' })).status, 400)
  assert.equal((await post({ email: 'nobody@example.test', scope: 'all' })).status, 404)
  assert.deepEqual((await status()).scope, { scope: 'all', skip: [] })
})

test('a saved scope shows in the status, survives a new manager, and going back to the default removes the file', async () => {
  const saved = await post({ email: 'erika@example.test', scope: '12m', skip: ['Trash', 'Archive', 'INBOX'] })
  assert.equal(saved.status, 200)
  assert.deepEqual(await saved.json(), { scope: '12m', skip: ['Archive', 'Trash'] })
  assert.deepEqual((await status()).scope, { scope: '12m', skip: ['Archive', 'Trash'] })
  const file = path.join(DATA_DIR, 'offline', 'scope.json')
  assert.ok(fs.existsSync(file))
  const again = createManager({ dataDir: DATA_DIR, accounts: () => [{ id: 'x', email: 'erika@example.test' }], makeClient: () => { throw new Error('unused') } })
  assert.deepEqual(again.scopeOf({ email: 'ERIKA@example.test' }), { scope: '12m', skip: ['Archive', 'Trash'] })
  const reset = await post({ email: 'erika@example.test', scope: 'all', skip: [] })
  assert.equal(reset.status, 200)
  assert.equal(fs.existsSync(file), false)
  assert.deepEqual((await status()).scope, { scope: 'all', skip: [] })
})

test('a damaged scope file is ignored and means everything', async () => {
  fs.mkdirSync(path.join(DATA_DIR, 'offline'), { recursive: true })
  fs.writeFileSync(path.join(DATA_DIR, 'offline', 'scope.json'), '{"erika@example.test":{"scope":"yesterday"},"x":')
  const m = createManager({ dataDir: DATA_DIR, accounts: () => [], makeClient: () => { throw new Error('unused') } })
  assert.deepEqual(m.scopeOf({ email: 'erika@example.test' }), { scope: 'all', skip: [] })
  assert.equal(fs.existsSync(path.join(DATA_DIR, 'offline', 'scope.json')), false)
})
