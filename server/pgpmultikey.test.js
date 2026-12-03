// Several private keys per account (a user with an old and a new key, or a
// GnuPG export of both): every key is kept, mail encrypted to any of them
// decrypts with the matching one, a locked key is unlocked with its own
// passphrase, the first key is the default for signing and can be changed,
// one key can be removed, and mail for a key that is not set up says which
// key it was encrypted to.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as openpgp from 'openpgp'

const TOKEN = 'pgp-multikey-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgpmulti-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')
const pgp = await import('./lib/pgp.js')
const { getAccount } = await import('./lib/state.js')
const { parseMessageSource } = await import('./lib/attachments.js')
const { buildPgpMail } = await import('./lib/pgpSend.js')
const { makeKey, inlineEncrypted, pgpMimeEncrypted, encryptFile } = await import('./fixtures/pgpMail.js')

const EMAIL = 'erika@example.test'
const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json', 'x-account': EMAIL }
const OLD_PASS = 'alte Passphrase'
const NEW_PASS = 'neue Passphrase'
let server, base, oldKey, newKey, stranger, acct

const api = (p, init = {}) => fetch(`${base}/api${p}`, { headers: H, ...init })
const put = (body) => api('/pgp', { method: 'PUT', body: JSON.stringify(body) })
const status = async () => (await api('/pgp/status')).json()
const fp = async (armored) => (await openpgp.readKey({ armoredKey: armored })).getFingerprint().toUpperCase()
const encSubkeyId = async (armored) => (await (await openpgp.readKey({ armoredKey: armored })).getEncryptionKey()).getKeyID().toHex().toUpperCase()
/** One armored block holding both keys, as `gpg --export-secret-keys --armor` makes it. */
async function bothInOneBlock(a, b) {
  const [ka, kb] = await Promise.all([openpgp.readPrivateKey({ armoredKey: a }), openpgp.readPrivateKey({ armoredKey: b })])
  const bytes = new Uint8Array([...ka.write(), ...kb.write()])
  return openpgp.armor(openpgp.enums.armor.privateKey, bytes)
}
async function decrypt(raw) {
  const parsed = await parseMessageSource(raw)
  return pgp.processPgp(pgp.findPgpPayload(parsed, raw), acct)
}
const inlineTo = (publicKey, text) => inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 's', text, publicKey })

before(async () => {
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({ email: EMAIL, imapHost: '127.0.0.1', smtpHost: '127.0.0.1', imapPass: 'x', smtpPass: 'x' }) })
  assert.equal(r.status, 200)
  acct = getAccount(EMAIL)
  ;[oldKey, newKey, stranger] = await Promise.all([
    makeKey({ type: 'rsa', email: EMAIL, passphrase: OLD_PASS }),
    makeKey({ email: EMAIL, passphrase: NEW_PASS }),
    makeKey({ email: 'someone-else@example.test' })
  ])
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(async () => {
  await api('/pgp', { method: 'DELETE' })
  await pgp.pgpLock()
})

test('a GnuPG export with two keys in one block keeps both; the first is the default', async () => {
  const r = await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey) })
  assert.equal(r.status, 200, await r.clone().text())
  const st = await status()
  assert.deepEqual(st.keys.map((k) => [k.fingerprint, k.isDefault, k.hasPassphrase, k.unlocked]), [
    [await fp(oldKey.publicKey), true, true, false],
    [await fp(newKey.publicKey), false, true, false]
  ])
  assert.equal(st.fingerprint, await fp(oldKey.publicKey), 'the old single-key fields describe the default key')
})

test('mail to either key decrypts with the matching one; each is unlocked with its own passphrase', async () => {
  await put({ privateAsc: oldKey.privateKey })
  await put({ privateAsc: newKey.privateKey }) // a second key is added, not swapped in
  assert.equal((await status()).keys.length, 2)

  const toNew = await inlineTo(newKey.publicKey, 'an den neuen Schlüssel')
  const toOld = await inlineTo(oldKey.publicKey, 'an den alten Schlüssel')
  assert.equal((await decrypt(toNew)).error, 'pgp_locked')

  assert.equal((await api('/pgp/unlock', { method: 'POST', body: JSON.stringify({ passphrase: NEW_PASS }) })).status, 200)
  assert.equal((await decrypt(toNew)).text.trim(), 'an den neuen Schlüssel')
  assert.equal((await decrypt(toOld)).error, 'pgp_locked', 'the old key has its own passphrase')
  const st = await status()
  assert.deepEqual(st.keys.map((k) => k.unlocked), [false, true])

  assert.equal((await api('/pgp/unlock', { method: 'POST', body: JSON.stringify({ passphrase: OLD_PASS }) })).status, 200)
  assert.equal((await decrypt(toOld)).text.trim(), 'an den alten Schlüssel')
  assert.equal((await api('/pgp/unlock', { method: 'POST', body: JSON.stringify({ passphrase: 'falsch' }) })).status, 401)
})

test('PGP/MIME and an encrypted file for the second key decrypt too', async () => {
  await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey), passphrase: NEW_PASS })
  const mime = await pgpMimeEncrypted({ from: 'max@example.test', to: EMAIL, subject: 'm', text: 'MIME an neu', publicKey: newKey.publicKey })
  assert.equal((await decrypt(mime)).text.trim(), 'MIME an neu')
  const file = await pgp.decryptFile(await encryptFile(Buffer.from('Datei an neu'), newKey.publicKey), acct)
  assert.equal(Buffer.from(file.data).toString('utf-8'), 'Datei an neu')
})

test('mail for a key that is not set up names the key it was encrypted to', async () => {
  await put({ privateAsc: newKey.privateKey, passphrase: NEW_PASS })
  const r = await decrypt(await inlineTo(stranger.publicKey, 'nicht für dich'))
  assert.equal(r.decrypted, false)
  assert.equal(r.error, 'pgp_wrong_key')
  assert.deepEqual(r.keyIds, [await encSubkeyId(stranger.publicKey)])
  const f = await pgp.decryptFile(await encryptFile(Buffer.from('x'), stranger.publicKey), acct)
  assert.equal(f.error, 'pgp_wrong_key')
})

test('saving: a wrong passphrase for every key stores nothing; the same key twice is kept once', async () => {
  const bad = await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey), passphrase: 'passt zu keinem' })
  assert.equal(bad.status, 400)
  assert.equal((await status()).hasPrivateKey, false)
  // The passphrase of one of them is fine: both are stored, that one is unlocked.
  assert.equal((await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey), passphrase: NEW_PASS })).status, 200)
  await put({ privateAsc: newKey.privateKey })
  const st = await status()
  assert.equal(st.keys.length, 2)
  assert.deepEqual(st.keys.map((k) => k.unlocked), [false, true])
})

test('the default key signs; it can be changed; one key can be removed', async () => {
  await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey) })
  await api('/pgp/unlock', { method: 'POST', body: JSON.stringify({ passphrase: OLD_PASS }) })
  await api('/pgp/unlock', { method: 'POST', body: JSON.stringify({ passphrase: NEW_PASS }) })
  const signer = async () => {
    const built = await buildPgpMail(acct, { from: { address: EMAIL }, to: 'max@example.test', subject: 's', text: 't' }, { sign: true, encrypt: false }, { date: new Date() })
    const sig = /-----BEGIN PGP SIGNATURE-----[\s\S]*?-----END PGP SIGNATURE-----/.exec(built.sends[0].raw.toString())[0]
    return (await openpgp.readSignature({ armoredSignature: sig })).getSigningKeyIDs().map((k) => k.toHex().toUpperCase())
  }
  const oldIds = (await openpgp.readKey({ armoredKey: oldKey.publicKey })).getKeyIDs().map((k) => k.toHex().toUpperCase())
  const newIds = (await openpgp.readKey({ armoredKey: newKey.publicKey })).getKeyIDs().map((k) => k.toHex().toUpperCase())
  assert.ok((await signer()).some((id) => oldIds.includes(id)), 'signed with the default (first) key')

  const newFp = await fp(newKey.publicKey)
  assert.equal((await api(`/pgp/keys/${newFp}/default`, { method: 'PUT' })).status, 200)
  assert.equal((await status()).keys[0].fingerprint, newFp)
  assert.ok((await signer()).some((id) => newIds.includes(id)), 'signed with the new default')

  assert.equal((await api(`/pgp/keys/${await fp(oldKey.publicKey)}`, { method: 'DELETE' })).status, 200)
  assert.deepEqual((await status()).keys.map((k) => k.fingerprint), [newFp])
  assert.equal((await api('/pgp/keys/0000000000000000000000000000000000000000', { method: 'DELETE' })).status, 404)
  assert.equal((await api('/pgp/keys/0000000000000000000000000000000000000000/default', { method: 'PUT' })).status, 404)
})

test('the key file holds only the keys as they were given: protected keys stay protected on disk', async () => {
  await put({ privateAsc: await bothInOneBlock(oldKey.privateKey, newKey.privateKey), passphrase: NEW_PASS })
  const text = fs.readFileSync(pgp.keyFileFor(acct), 'utf-8')
  const stored = []
  for (const block of text.match(/-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?-----END PGP PRIVATE KEY BLOCK-----/g)) {
    stored.push(...await openpgp.readPrivateKeys({ armoredKeys: block }))
  }
  assert.equal(stored.length, 2)
  for (const k of stored) assert.equal(k.isDecrypted(), false, 'never written unlocked')
  assert.ok(!text.includes(NEW_PASS))
})
