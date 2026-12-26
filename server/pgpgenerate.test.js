import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as openpgp from 'openpgp'

const TOKEN = 'pgp-generate-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgpgen-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json', 'x-account': 'a@example.test' }
const PASS = 'lange Passphrase'
let server, base
const api = (p, init = {}) => fetch(`${base}/api${p}`, { headers: H, ...init })
const create = (passphrase) => api('/pgp/generate', { method: 'POST', body: JSON.stringify({ passphrase }) })

before(async () => {
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  const account = { email: 'a@example.test', name: 'Erika Muster', imapHost: '127.0.0.1', smtpHost: '127.0.0.1', imapPass: 'x', smtpPass: 'x' }
  assert.equal((await api('/accounts', { method: 'POST', body: JSON.stringify(account) })).status, 200)
  assert.equal(state.accounts.length, 1)
})
after(async () => {
  await new Promise(r => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('a short passphrase creates nothing', async () => {
  for (const bad of [undefined, '', 'short', 'x'.repeat(201)]) assert.equal((await create(bad)).status, 400)
  assert.equal((await (await api('/pgp/status')).json()).hasPrivateKey, false)
})

test('two creations at once leave one key', async () => {
  const codes = (await Promise.all([create(PASS), create(PASS)])).map((r) => r.status).sort()
  assert.deepEqual(codes, [200, 409])
  assert.equal((await api('/pgp', { method: 'DELETE' })).status, 200)
})

test('a created key is protected, unlocked, named after the account and only once', async () => {
  const res = await create(PASS)
  assert.equal(res.status, 200)
  const { state: st } = await res.json()
  assert.equal(st.hasPassphrase, true)
  assert.equal(st.unlocked, true)
  assert.deepEqual(st.userIds, [{ name: 'Erika Muster', email: 'a@example.test' }])
  assert.equal((await create(PASS)).status, 409)

  const fp = st.fingerprint
  const backup = await (await api(`/pgp/keys/${fp}/export?part=private`)).text()
  const key = await openpgp.readPrivateKey({ armoredKey: backup })
  assert.equal(key.isDecrypted(), false)
  await openpgp.decryptKey({ privateKey: key, passphrase: PASS })
  const pub = await (await api(`/pgp/keys/${fp}/export?part=public`)).text()
  assert.match(pub, /PUBLIC KEY BLOCK/)
  assert.doesNotMatch(pub, /PRIVATE/)
  assert.equal((await api(`/pgp/keys/${'0'.repeat(40)}/export?part=public`)).status, 404)
})

test('an imported key without a passphrase is never written out', async () => {
  const bare = await openpgp.generateKey({ userIDs: [{ email: 'a@example.test' }], format: 'armored' })
  assert.equal((await api('/pgp', { method: 'PUT', body: JSON.stringify({ privateAsc: bare.privateKey }) })).status, 200)
  const st = await (await api('/pgp/status')).json()
  const open = st.keys.find((k) => !k.hasPassphrase)
  assert.equal((await api(`/pgp/keys/${open.fingerprint}/export?part=private`)).status, 409)
})
