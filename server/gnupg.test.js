import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const TOKEN = 'gnupg-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-gnupg-'))
const GNUPGHOME = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-gnupghome-'))
fs.chmodSync(GNUPGHOME, 0o700)
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
process.env.GNUPGHOME = GNUPGHOME
process.env.LEOPOSTA_GNUPG = 'on'

const gpg = (...args) => execFileSync('gpg', ['--homedir', GNUPGHOME, '--batch', '--yes', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const EMAIL = 'erika@example.test'

const { createApp } = await import('./index.js')
const pgp = await import('./lib/pgp.js')
const gnupg = await import('./lib/gnupg.js')
const { getAccount } = await import('./lib/state.js')
const { parseMessageSource } = await import('./lib/attachments.js')
const { makeKey, inlineEncrypted, pgpMimeEncrypted, encryptFile } = await import('./fixtures/pgpMail.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json', 'x-account': EMAIL }
let server, base, acct, gnupgPublic, gnupgFpr, gnupgEncId, leopostaKey

before(async () => {
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({ email: EMAIL, imapHost: '127.0.0.1', smtpHost: '127.0.0.1', imapPass: 'x', smtpPass: 'x' }) })
  assert.equal(r.status, 200)
  acct = getAccount(EMAIL)
  gpg('--passphrase', '', '--quick-gen-key', `Erika Muster <${EMAIL}>`, 'ed25519', 'cert,sign', 'never')
  const colons = gpg('--list-secret-keys', '--with-colons')
  gnupgFpr = /^fpr:+([0-9A-F]{40}):/m.exec(colons)[1]
  gpg('--passphrase', '', '--quick-add-key', gnupgFpr, 'cv25519', 'encr', 'never')
  gnupgEncId = gpg('--list-secret-keys', '--with-colons').split('\n').filter((l) => l.startsWith('ssb:')).map((l) => l.split(':')[4])[0]
  gnupgPublic = gpg('--armor', '--export', gnupgFpr)
  leopostaKey = await makeKey({ email: EMAIL })
})
after(async () => {
  await new Promise((r) => server.close(r))
  try { execFileSync('gpgconf', ['--homedir', GNUPGHOME, '--kill', 'all']) } catch {}
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
  fs.rmSync(GNUPGHOME, { recursive: true, force: true })
})

const decrypt = async (raw) => {
  const parsed = await parseMessageSource(raw)
  return pgp.processPgp(pgp.findPgpPayload(parsed, raw), acct)
}
const setUse = (enabled) => fetch(`${base}/api/pgp/gnupg`, { method: 'PUT', headers: H, body: JSON.stringify({ enabled }) })
const gnupgState = async () => (await fetch(`${base}/api/pgp/gnupg`, { headers: H })).json()

test('GnuPG\'s secret keys are listed by IDs and user IDs only', async () => {
  const keys = await gnupg.secretKeys()
  assert.equal(keys.length, 1)
  assert.equal(keys[0].fingerprint, gnupgFpr)
  assert.ok(keys[0].keyIds.includes(gnupgEncId))
  assert.deepEqual(keys[0].userIds, [`Erika Muster <${EMAIL}>`])
  const st = await gnupgState()
  assert.deepEqual([st.available, st.enabled], [true, null])
  assert.equal(st.keys.length, 1)
})

test('undecided: mail only GnuPG can read asks once, with the key it is for; nothing is run', async () => {
  await pgp.savePgp(acct, { privateAsc: leopostaKey.privateKey })
  const r = await decrypt(await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text: 'für GnuPG', publicKey: gnupgPublic }))
  assert.equal(r.decrypted, false)
  assert.equal(r.error, 'pgp_gnupg_available')
  assert.deepEqual(r.keyIds, [gnupgEncId])
  assert.equal(r.gnupgKey, gnupgFpr)
})

test('enabled: inline, PGP/MIME (with attachment) and an encrypted file are decrypted by gpg', async () => {
  assert.equal((await setUse(true)).status, 200)
  assert.equal((await gnupgState()).enabled, true)
  const inline = await decrypt(await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text: 'Grüße über GnuPG ✓', publicKey: gnupgPublic }))
  assert.equal(inline.decrypted, true)
  assert.equal(inline.text.trim(), 'Grüße über GnuPG ✓')
  assert.equal(inline.via, 'gnupg')
  const mime = await decrypt(await pgpMimeEncrypted({ from: 'max@example.test', to: EMAIL, subject: 'm', text: 'MIME über GnuPG', attachments: [{ filename: 'plan.txt', content: 'Plan', contentType: 'text/plain' }], publicKey: gnupgPublic }))
  assert.equal(mime.text.trim(), 'MIME über GnuPG')
  assert.deepEqual(mime.attachments.map((a) => a.filename), ['plan.txt'])
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0, 255, 1, 254])])
  const file = await pgp.decryptFile(await encryptFile(pdf, gnupgPublic, { filename: 'report.pdf' }), acct)
  assert.equal(file.decrypted, true)
  assert.ok(Buffer.from(file.data).equals(pdf), 'exact bytes')
  assert.equal(file.filename, 'report.pdf')
})

test('gpg names the addresses of the key that signed', async () => {
  const text = path.join(DATA_DIR, 'signed.txt')
  fs.writeFileSync(text, 'signiert')
  const armored = gpg('--trust-model', 'always', '--armor', '--sign', '--encrypt', '-r', EMAIL, '--output', '-', text)
  const raw = Buffer.from(['From: max@example.test', `To: ${EMAIL}`, 'Content-Type: text/plain', '', armored].join('\n'))
  const r = await decrypt(raw)
  assert.deepEqual([r.via, r.signed, r.verified], ['gnupg', true, true])
  assert.deepEqual(r.signerAddresses, [EMAIL])
})

test('Leoposta\'s own key still decrypts its own mail without gpg', async () => {
  const r = await decrypt(await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text: 'eigener Schlüssel', publicKey: leopostaKey.publicKey }))
  assert.equal(r.text.trim(), 'eigener Schlüssel')
  assert.notEqual(r.via, 'gnupg')
})

test('disabled ("no"): no question, no gpg; the message says the key is missing', async () => {
  assert.equal((await setUse(false)).status, 200)
  const r = await decrypt(await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text: 'x', publicKey: gnupgPublic }))
  assert.equal(r.error, 'pgp_wrong_key')
  assert.equal((await gnupgState()).enabled, false)
})

test('mail for a key neither Leoposta nor GnuPG has: pgp_wrong_key, even when enabled', async () => {
  await setUse(true)
  const stranger = await makeKey({ email: 'someone@example.test' })
  const r = await decrypt(await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text: 'x', publicKey: stranger.publicKey }))
  assert.equal(r.error, 'pgp_wrong_key')
})

test('the decision is kept across a restart and does not disturb the remembered account', async () => {
  await setUse(true)
  const { setRememberedAccount, getRememberedAccount, getSetting } = await import('./lib/state.js')
  setRememberedAccount(EMAIL)
  assert.equal(getSetting('useGnupg'), true)
  assert.equal(getRememberedAccount(), EMAIL)
  const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'ui-state.json'), 'utf-8'))
  assert.deepEqual([saved.useGnupg, saved.activeAccount], [true, EMAIL])
})

test('PUT /api/pgp/gnupg takes only true or false', async () => {
  assert.equal((await setUse('yes')).status, 400)
})

test('a key created in GnuPG is seen at once, not after the cache time', async () => {
  const before = (await gnupg.secretKeys()).length
  gpg('--passphrase', '', '--quick-gen-key', 'Max Muster <max@example.test>', 'ed25519', 'cert,sign', 'never')
  assert.equal((await gnupg.secretKeys()).length, before + 1)
})
