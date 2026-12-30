import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SMTPServer } from 'smtp-server'

const TOKEN = 'smime-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-smime-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')
const { getAccount, removeAccount } = await import('./lib/state.js')
const store = await import('./lib/smime/store.js')
const { parseMessageSource } = await import('./lib/attachments.js')
const { messageView } = await import('./lib/messageView.js')
const { findAttachment } = await import('./routes/mail.js')
const { unlockLimiter } = await import('./routes/smime.js')
const pki = await import('./fixtures/smimePki.js')

const ME = 'erika@example.test'
const MAX = 'max@example.test'
const LINA = 'lina@example.test'
const FILE_PASSWORD = 'file password 1'
const PASS = 'Passwort für Schlüssel'
const received = []
const logged = []
let server, base, smtp, authority, erika, max, lina

const headers = (account) => ({ 'x-leoposta-token': TOKEN, 'content-type': 'application/json', ...(account ? { 'x-account': account } : {}) })
async function api(method, url, body, account = ME) {
  const res = await fetch(`${base}/api${url}`, { method, headers: headers(account), ...(body ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, headers: res.headers, body: await res.json() }
}
const p12 = (who, password = FILE_PASSWORD) => pki.pkcs12(who, password).toString('base64')
const importMine = (extra = {}) => api('POST', '/smime/import', { file: p12(erika), password: FILE_PASSWORD, passphrase: PASS, ...extra })
const unlock = () => api('POST', '/smime/unlock', { passphrase: PASS })
const lock = () => api('POST', '/smime/lock')
const fingerprintOf = (who) => crypto.createHash('sha256').update(who.der).digest('hex').toUpperCase()
const trust = (ca, confirm = fingerprintOf(ca)) => api('POST', '/smime/authorities', { file: ca.der.toString('base64'), confirm })
const addList = (file, issuer) => api('POST', '/smime/revocations', { file: file.toString('base64'), issuer: issuer?.pem.toString('base64') })
const send = (body) => api('POST', '/send', { to: [MAX], subject: 'Betreff', body: 'geheimer Text ✓', ...body })

function open(raw, { from = ME, account = ME } = {}) {
  const head = { from: 'x', fromAddress: from, to: [], cc: [], bcc: [], subject: '', date: new Date(0).toISOString() }
  return messageView({ head, source: raw, flags: [], acct: getAccount(account), folder: 'INBOX', uid: 1 })
}
const learnFrom = (who, address) => open(pki.signedMail(who, 'Hallo', { from: address }), { from: address })
const files = (dir = DATA_DIR) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.startsWith('smime'))

before(async () => {
  for (const level of ['log', 'warn', 'error']) {
    const original = console[level]
    console[level] = (...args) => { logged.push(args.map(String).join(' ')); original(...args) }
  }
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
  smtp = new SMTPServer({
    secure: false, authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(_a, _s, cb) { cb(null, { user: 'x' }) },
    onData(stream, session, cb) {
      const chunks = []
      stream.on('data', (c) => chunks.push(c))
      stream.on('end', () => { received.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(chunks) }); cb() })
    }
  })
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r))
  authority = pki.root()
  const middle = authority.intermediate('Example Test Issuer')
  erika = middle.issue({ email: ME })
  max = middle.issue({ email: MAX, name: 'Max Muster', key: 'ec' })
  lina = middle.issue({ email: LINA, name: 'Lina Muster' })
  for (const email of [ME, MAX]) {
    const r = await api('POST', '/accounts', {
      email, name: email === ME ? 'Erika Muster' : 'Max Muster', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x',
      smtpHost: '127.0.0.1', smtpPort: smtp.server.address().port, smtpTls: false, smtpPass: 'x'
    })
    assert.equal(r.status, 200)
  }
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => smtp.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => { received.length = 0; unlockLimiter.reset() })

test('without a certificate nothing is signed, encrypted or sent', async () => {
  const { body } = await api('GET', '/smime/status')
  assert.deepEqual(body, { account: ME, hasCertificate: false, canSign: false, canEncrypt: false, unlocked: false, certificates: [] })
  assert.equal((await unlock()).status, 404)
  for (const smime of [{ sign: true }, { encrypt: true }, { sign: true, encrypt: true }]) {
    const r = await send({ smime })
    assert.equal(r.status, 400)
    assert.equal(r.body.code, 'smime_no_own_certificate')
  }
  assert.equal(received.length, 0)
})

test('a refused import stores nothing and names the reason', async () => {
  const cases = [
    [{ password: 'wrong secret' }, 'smime_bad_password'], [{ file: 'AAAA' }, 'smime_bad_file'],
    [{ passphrase: 'short' }], [{ file: 'not base64!' }], [{ file: 'A'.repeat(350_004) }], [{ password: 5 }], [{ passphrase: undefined }]
  ]
  for (const [change, code] of cases) {
    const r = await importMine(change)
    assert.equal(r.status, 400, JSON.stringify(Object.keys(change)))
    if (code) assert.equal(r.body.code, code)
    assert.doesNotMatch(JSON.stringify(r.body), /wrong secret|file password|Passwort für/)
  }
  assert.deepEqual(files(), [])
})

test('an imported key is stored sealed with the new passphrase, and never answered', async () => {
  const r = await importMine()
  assert.equal(r.status, 200)
  assert.equal(r.body.state.hasCertificate, true)
  assert.equal(r.body.state.unlocked, false)
  const [cert] = r.body.state.certificates
  assert.deepEqual(cert.addresses, [ME])
  assert.equal(cert.issuer, 'Example Test Issuer')
  assert.doesNotMatch(JSON.stringify(r.body), /"key"|"certificate"|PRIVATE/)
  assert.doesNotMatch(JSON.stringify((await api('GET', '/smime/status')).body), /"key"|"certificate"|PRIVATE/)

  const [file] = fs.readdirSync(path.join(DATA_DIR, 'smime-keys'))
  const full = path.join(DATA_DIR, 'smime-keys', file)
  assert.equal(fs.statSync(full).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.dirname(full)).mode & 0o777, 0o700)
  const [stored] = JSON.parse(fs.readFileSync(full, 'utf-8'))
  const sealed = pki.temp(Buffer.from(stored.key, 'base64'))
  const read = (password) => pki.openssl(['pkcs8', '-inform', 'DER', '-in', sealed, '-passin', `pass:${password}`])
  assert.match(read(PASS).toString(), /BEGIN PRIVATE KEY/)
  assert.throws(() => read(FILE_PASSWORD))
  assert.match(pki.openssl(['asn1parse', '-inform', 'DER', '-in', sealed]).toString(), /PBES2[\s\S]*PBKDF2[\s\S]*0927C0[\s\S]*hmacWithSHA256[\s\S]*aes-256-cbc/)

  assert.equal((await api('GET', '/smime/status', null, MAX)).body.hasCertificate, false)
})

test('the imported account certificate suffices for encrypted mail to oneself', async () => {
  assert.deepEqual((await api('GET', '/smime/recipients')).body.recipients, [])
  const lookup = (account) => api('POST', '/smime/lookup', { recipients: [ME.toUpperCase()] }, account)
  assert.deepEqual((await lookup(ME)).body, { found: [ME], missing: [] })
  assert.deepEqual((await lookup(MAX)).body, { found: [], missing: [ME] })
  const result = await send({ to: [ME], smime: { encrypt: true } })
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.deepEqual(received.map((m) => m.to), [[ME]])
  assert.doesNotMatch(received[0].raw.toString(), /geheimer Text/)
  const cms = (await parseMessageSource(received[0].raw)).attachments[0].content
  assert.match(pki.decryptCms(erika, cms).toString(), /geheimer Text/)
})

test('five wrong passphrases lock the route for a while; the right one opens the key', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/smime/unlock', { passphrase: `wrong ${i}` })).status, 401)
  const stopped = await unlock()
  assert.equal(stopped.status, 429)
  assert.ok(Number(stopped.headers.get('retry-after')) >= 1)
  unlockLimiter.reset()
  assert.equal((await api('POST', '/smime/unlock', {})).status, 401)
  assert.equal((await unlock()).status, 200)
  assert.equal((await api('GET', '/smime/status')).body.unlocked, true)
  await lock()
  assert.equal((await api('GET', '/smime/status')).body.unlocked, false)
})

test('an authority is trusted only after its fingerprint was confirmed', async () => {
  const signed = pki.signedMail(max, 'Hallo', { from: MAX })
  assert.equal((await open(signed, { from: MAX })).pgp.reason, 'untrusted')
  const file = authority.der.toString('base64')
  const asked = await api('POST', '/smime/authorities', { file })
  assert.equal(asked.body.trusted, false)
  assert.match(asked.body.authority.fingerprint, /^[0-9A-F]{64}$/)
  assert.deepEqual((await api('GET', '/smime/authorities')).body.authorities, [])
  assert.equal((await api('POST', '/smime/authorities', { file: max.der.toString('base64'), confirm: fingerprintOf(max) })).body.code, 'smime_bad_authority')
  for (const wrong of [true, fingerprintOf(max), fingerprintOf(authority).toLowerCase(), '']) {
    const refused = await trust(authority, wrong)
    assert.deepEqual([refused.status, refused.body.code], [409, 'smime_other_authority'])
  }
  assert.deepEqual((await api('GET', '/smime/authorities')).body.authorities, [])
  assert.deepEqual((await api('GET', '/smime/recipients')).body.recipients, [], 'nothing is learned from an untrusted signature')
  assert.equal((await trust(authority)).body.trusted, true)
  assert.equal((await api('GET', '/smime/authorities')).body.authorities[0].fingerprint, asked.body.authority.fingerprint)
})

test('learning needs current lists from the root and the intermediate, without adding any trust', async () => {
  const first = await learnFrom(max, MAX)
  assert.deepEqual([first.pgp.verified, first.pgp.reason], [null, 'revocation_unknown'])
  const older = pki.crl(authority)
  const current = pki.crl(authority)
  assert.equal((await addList(current)).status, 200)
  assert.equal((await addList(current)).status, 200)
  assert.equal((await addList(older)).body.code, 'smime_old_crl')
  assert.equal((await addList(max.pem)).body.code, 'smime_bad_crl')
  const middle = pki.crl(max.issuer)
  assert.equal((await addList(middle, authority)).body.code, 'smime_bad_crl')
  assert.equal((await learnFrom(max, MAX)).pgp.reason, 'revocation_unknown')
  assert.deepEqual((await api('GET', '/smime/recipients')).body.recipients, [])
  assert.equal((await addList(middle, max.issuer)).status, 200)
  const lists = (await api('GET', '/smime/revocations')).body.revocations
  assert.deepEqual(lists.map((entry) => entry.fingerprint), [fingerprintOf(authority), fingerprintOf(max.issuer)])
  assert.ok(lists.every((entry) => !entry.list && !entry.certificate && entry.expires > Date.now()))
  assert.equal((await api('GET', '/smime/authorities')).body.authorities.length, 1)
})

test('a verified signed mail says what was checked, and its certificate is learned', async () => {
  const raw = pki.signedMail(max, 'Hallo Erika', { from: MAX })
  const { pgp, body, attachments } = await open(raw, { from: MAX })
  assert.equal(pgp.kind, 'smime')
  assert.equal(pgp.verified, true)
  assert.equal(pgp.reason, undefined)
  assert.equal(pgp.authority, 'Example Test Root')
  assert.deepEqual(pgp.signerAddresses, [MAX])
  assert.equal(pgp.revocationChecked, true)
  assert.ok(pgp.revocationExpires > Date.now() && pgp.revocationExpires <= Date.now() + 7 * 86400000)
  assert.deepEqual(pgp.notChecked, [])
  assert.equal(body.trim(), 'Hallo Erika')
  assert.deepEqual(attachments, [])
  const { recipients } = (await api('GET', '/smime/recipients')).body
  assert.deepEqual(recipients.map((r) => r.address), [MAX])
  assert.doesNotMatch(JSON.stringify(recipients), /"certificate"/)
})

test('a changed text, another sender and two senders are never verified nor learned', async () => {
  const raw = pki.signedMail(lina, 'Hallo Erika', { from: LINA }).toString()
  const changed = await open(Buffer.from(raw.replace('Hallo', 'Hollo')), { from: LINA })
  assert.equal(changed.pgp.verified, false)
  const other = await open(Buffer.from(raw.replace(`<${ME}>`, `<${MAX}>`).replace(LINA, MAX)), { from: MAX })
  assert.equal(other.pgp.verified, null)
  assert.equal(other.pgp.reason, 'address')
  const twoHeaders = await open(Buffer.from(`From: ${MAX}\r\n${raw}`), { from: LINA })
  assert.equal(twoHeaders.pgp.verified, null)
  const twoAddresses = await open(Buffer.from(raw.replace(`From: ${LINA}`, `From: ${LINA}, ${MAX}`)), { from: LINA })
  assert.equal(twoAddresses.pgp.verified, null)
  const shownAsOther = await open(Buffer.from(raw), { from: MAX })
  assert.equal(shownAsOther.pgp.verified, null)
  assert.deepEqual((await api('GET', '/smime/recipients')).body.recipients.map((r) => r.address), [MAX])
})

test('text next to the signed part is kept apart', async () => {
  const signed = pki.signedMail(max, 'Signed words', { from: MAX }).toString()
  const { pgp, body } = await open(Buffer.from(signed.replace('--sig--', '--sig\r\nContent-Type: text/plain\r\n\r\nInjected words\r\n--sig--')), { from: MAX })
  assert.doesNotMatch(body, /Injected/)
  assert.match(pgp.outside.text, /Injected words/)
})

test('a signed mail goes out as multipart/signed that OpenSSL accepts', async () => {
  await lock()
  const locked = await send({ smime: { sign: true } })
  assert.equal(locked.status, 423)
  assert.equal(locked.body.code, 'smime_locked')
  assert.equal(received.length, 0)
  await unlock()
  const attachments = [{ filename: 'Übersicht.bin', content: Buffer.from([0, 1, 2, 255]).toString('base64'), contentType: 'application/octet-stream' }]
  const r = await send({ smime: { sign: true }, bcc: [LINA], attachments })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(received.map((m) => m.to), [[MAX, LINA]])
  const raw = received[0].raw
  assert.doesNotMatch(raw.toString(), /^Bcc:/im)
  assert.match(pki.verifyMail(raw, authority).toString(), /geheimer Text =E2=9C=93/)
  const shown = await open(raw, { account: MAX })
  assert.equal(shown.pgp.verified, true)
  assert.equal(shown.body.trim(), 'geheimer Text ✓')
  assert.deepEqual(shown.attachments.map((a) => a.filename), ['Übersicht.bin'])
  const att = await findAttachment(await parseMessageSource(raw), shown.attachments[0].id, getAccount(MAX), raw)
  assert.deepEqual([...att.att.content], [0, 1, 2, 255])
})

test('an encrypted mail needs a certificate of everyone, and carries nothing in clear', async () => {
  const lookup = await api('POST', '/smime/lookup', { recipients: [MAX, LINA] })
  assert.deepEqual(lookup.body, { found: [MAX], missing: [LINA] })
  const missing = await send({ to: [MAX], bcc: [LINA], smime: { sign: true, encrypt: true } })
  assert.equal(missing.status, 400)
  assert.equal(missing.body.code, 'smime_missing_certificates')
  assert.deepEqual(missing.body.missing, [LINA])
  assert.equal(received.length, 0)

  await learnFrom(lina, LINA)
  const r = await send({ to: [MAX], bcc: [LINA], smime: { sign: true, encrypt: true }, attachments: [{ filename: 'plan.txt', content: Buffer.from('der Plan').toString('base64'), contentType: 'text/plain' }] })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  assert.deepEqual(received.map((m) => m.to), [[MAX], [LINA]])
  for (const m of received) assert.doesNotMatch(m.raw.toString(), /^Bcc:|geheimer|der Plan|plan\.txt|multipart\/signed/im)
  const cmsOf = async (raw) => (await parseMessageSource(raw)).attachments[0].content
  const plain = pki.decryptCms(max, await cmsOf(received[0].raw)).toString()
  assert.match(plain, /^Content-Type: multipart\/signed/)
  assert.match(pki.decryptCms(lina, await cmsOf(received[1].raw)).toString(), /geheimer Text/)
  const printed = pki.openssl(['cms', '-cmsout', '-print', '-inform', 'DER', '-in', pki.temp(await cmsOf(received[0].raw))]).toString()
  assert.equal(printed.match(/encryptedKey:/g).length, 2, 'the main copy names only Max and Erika, not the Bcc recipient')

  const shown = await open(received[0].raw)
  assert.equal(shown.pgp.decrypted, true)
  assert.equal(shown.pgp.verified, true)
  assert.equal(shown.body.trim(), 'geheimer Text ✓')
  assert.deepEqual(shown.attachments.map((a) => a.filename), ['plan.txt'])
  const id = shown.attachments[0].id
  const parsed = await parseMessageSource(received[0].raw)
  assert.equal((await findAttachment(parsed, id, getAccount(ME), received[0].raw)).att.content.toString(), 'der Plan')

  await lock()
  const closed = await open(received[0].raw)
  assert.deepEqual([closed.pgp.decrypted, closed.pgp.error, closed.body, closed.bodyHtml], [false, 'smime_locked', '', ''])
  const att = await findAttachment(parsed, id, getAccount(ME), received[0].raw)
  assert.deepEqual([att.status, att.error], [423, 'smime_locked'])
})

test('encryption alone works with a locked key and is not called signed', async () => {
  const r = await send({ smime: { encrypt: true } })
  assert.equal(r.status, 200, JSON.stringify(r.body))
  await unlock()
  const { pgp } = await open(received[0].raw)
  assert.deepEqual([pgp.encrypted, pgp.decrypted, pgp.signed, pgp.verified], [true, true, false, undefined])
})

test('a signature around the ciphertext does not vouch for the text', async () => {
  const inner = pki.opaqueBody(pki.encryptCms([erika], Buffer.from(pki.textPart('Fremder Text'))))
  const raw = pki.mail(pki.detachedBody(inner.trimEnd(), pki.signCms(max, Buffer.from(inner.trimEnd()))), { from: MAX })
  const { pgp, body } = await open(raw, { from: MAX })
  assert.equal(body.trim(), 'Fremder Text')
  assert.equal(pgp.verified, null)
  assert.equal(pgp.reason, 'outside_encryption')
})

test('what cannot be protected is refused and not sent in clear', async () => {
  const later = new Date(Date.now() + 3600e3).toISOString()
  for (const [body, code] of [
    [{ smime: { sign: true }, pgp: { sign: true } }, 'two_protections'],
    [{ smime: { sign: true }, scheduled: later }, 'pgp_not_schedulable'],
    [{ smime: { encrypt: true }, to: ['stranger@example.test'] }, 'smime_missing_certificates']
  ]) {
    const r = await send(body)
    assert.equal(r.status, 400)
    assert.equal(r.body.code, code)
  }
  assert.equal(received.length, 0)
})

test('hostile and foreign S/MIME data gives a clear state instead of an error', async () => {
  const cases = [
    [Buffer.from('30800000', 'hex'), 'smime_unreadable'],
    [Buffer.alloc(200_000, 0x30), 'smime_unreadable'],
    [Buffer.from('a080'.repeat(50_000), 'hex'), 'smime_unreadable'],
    [pki.encryptCms([max], Buffer.from('x')), 'smime_wrong_certificate']
  ]
  for (const [der, code] of cases) {
    const started = Date.now()
    const { pgp, body, attachments } = await open(pki.mail(pki.opaqueBody(der), { from: MAX }), { from: MAX })
    assert.equal(pgp.error, code)
    assert.equal(body, '')
    assert.deepEqual(attachments.map((a) => a.filename), ['smime.p7m'], 'the part can still be saved')
    assert.ok(Date.now() - started < 5000)
  }
})

test('another certificate for a known address is told, each time it is used', async () => {
  const first = await learnFrom(max, MAX)
  assert.equal(first.pgp.certificateChanged, undefined)
  const newcomer = authority.intermediate('Second Test Issuer').issue({ email: MAX, name: 'Max Muster' })
  assert.equal((await addList(pki.crl(newcomer.issuer), newcomer.issuer)).status, 200)
  for (let i = 0; i < 2; i++) {
    const { pgp } = await learnFrom(newcomer, MAX)
    assert.equal(pgp.verified, true)
    assert.equal(pgp.certificateChanged.issuer, 'Example Test Issuer')
  }
  assert.equal((await learnFrom(max, MAX)).pgp.certificateChanged, undefined, 'the first one is not new')
  const signOnly = authority.issue({ email: MAX, usage: 'digitalSignature' })
  assert.ok((await learnFrom(signOnly, MAX)).pgp.certificateChanged, 'also when it cannot encrypt')
  const { recipients } = (await api('GET', '/smime/recipients')).body
  const entry = recipients.find((r) => r.fingerprint === fingerprintOf(newcomer))
  assert.equal(entry.changed.issuer, 'Example Test Issuer')
  assert.equal((await api('DELETE', `/smime/recipients/${encodeURIComponent(MAX)}/${entry.fingerprint}`)).status, 200)
})

test('asking for the state does not keep the key unlocked; using it does', async (t) => {
  await send({ smime: { encrypt: true } })
  const [{ raw }] = received
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const minutes = (n) => t.mock.timers.tick(n * 60_000)
  const unlocked = async () => { unlockLimiter.reset(); return (await api('GET', '/smime/status')).body.unlocked }
  await unlock()
  minutes(14)
  assert.equal(await unlocked(), true)
  await learnFrom(max, MAX)
  minutes(2)
  assert.equal(await unlocked(), false)
  await unlock()
  minutes(14)
  assert.equal((await open(raw)).pgp.decrypted, true)
  minutes(2)
  assert.equal(await unlocked(), true)
  minutes(14)
  assert.equal(await unlocked(), false)
})

test('an account removed during an import or unlock keeps nothing', async () => {
  const email = 'gone@example.test'
  const add = () => api('POST', '/accounts', { email, name: 'Gone', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x', smtpHost: '127.0.0.1', smtpPort: 1, smtpTls: false, smtpPass: 'x' })
  const data = () => ({ file: new Uint8Array(pki.pkcs12(authority.issue({ email }), FILE_PASSWORD)), password: FILE_PASSWORD, passphrase: PASS })
  assert.equal((await add()).status, 200)
  const acct = getAccount(email)
  const importing = store.importOwn(acct, data())
  removeAccount(email)
  store.removeAccountCertificates(acct)
  await assert.rejects(importing, { code: 'smime_account_gone' })
  assert.deepEqual(store.ownCertificates(acct), [])

  assert.equal((await add()).status, 200)
  const again = getAccount(email)
  await store.importOwn(again, data())
  const [entry] = store.ownCertificates(again)
  const unlocking = store.unlockOwn(again, PASS)
  store.removeOwn(again, entry.fingerprint)
  await assert.rejects(unlocking, { code: 'smime_no_certificate' })
  assert.equal(store.keyOf(entry), null)
  removeAccount(email)
})

test('an updated list stops previously learned encryption and leaves old messages readable', async () => {
  const lookup = (address) => api('POST', '/smime/lookup', { recipients: [address] })
  assert.deepEqual((await lookup(LINA)).body.found, [LINA])
  const der = pki.openssl(['crl', '-outform', 'DER'], pki.crl(lina.issuer, [lina]))
  assert.equal((await addList(der, lina.issuer)).status, 200)
  const opened = await learnFrom(lina, LINA)
  assert.deepEqual([opened.pgp.verified, opened.pgp.reason, opened.body.trim()], [null, 'revoked', 'Hallo'])
  assert.deepEqual((await lookup(LINA)).body.missing, [LINA])
  assert.equal((await send({ to: [LINA], smime: { encrypt: true } })).body.code, 'smime_missing_certificates')
  assert.equal(received.length, 0)
  assert.equal((await addList(pki.crl(lina.issuer), lina.issuer)).status, 200)
  assert.deepEqual((await lookup(LINA)).body.found, [LINA])
})

test('learned certificates and authorities can be removed again', async () => {
  const { recipients } = (await api('GET', '/smime/recipients')).body
  const gone = recipients.find((r) => r.address === MAX)
  assert.equal((await api('DELETE', `/smime/recipients/${encodeURIComponent(MAX)}/${gone.fingerprint}`)).status, 200)
  assert.equal((await api('DELETE', `/smime/recipients/${encodeURIComponent(MAX)}/${gone.fingerprint}`)).status, 404)
  assert.deepEqual((await api('POST', '/smime/lookup', { recipients: [MAX] })).body.missing, [MAX])
  assert.equal((await api('POST', '/smime/lookup', { recipients: 'x' })).status, 400)
  const [ca] = (await api('GET', '/smime/authorities')).body.authorities
  assert.equal((await api('DELETE', `/smime/authorities/${ca.fingerprint}`)).status, 200)
  assert.equal((await api('DELETE', `/smime/authorities/${ca.fingerprint}`)).status, 404)
  assert.deepEqual((await api('POST', '/smime/lookup', { recipients: [LINA] })).body.missing, [LINA], 'without its authority a learned certificate is not used')
})

test('a locally imported identity also respects its issuer’s list', async () => {
  assert.equal((await addList(pki.crl(erika.issuer, [erika]), erika.issuer)).status, 200)
  assert.deepEqual((await api('POST', '/smime/lookup', { recipients: [ME] })).body.missing, [ME])
  assert.equal((await send({ to: [ME], smime: { encrypt: true } })).body.code, 'smime_revoked')
  assert.equal(received.length, 0)
  const url = '/smime/revocations/' + fingerprintOf(erika.issuer)
  assert.equal((await api('DELETE', url)).status, 200)
  assert.equal((await api('DELETE', url)).status, 404)
})

test('a certificate is removed alone or with its account', async () => {
  const { certificates } = (await api('GET', '/smime/status')).body
  assert.equal((await api('DELETE', '/smime/certificates/unknown')).status, 404)
  assert.equal((await api('DELETE', `/smime/certificates/${certificates[0].fingerprint}`, null, MAX)).status, 404)
  assert.equal((await api('DELETE', `/smime/certificates/${certificates[0].fingerprint}`)).body.state.hasCertificate, false)
  assert.equal((await importMine()).status, 200)
  assert.equal((await api('GET', '/smime/status')).body.unlocked, false, 'the removed key was forgotten')
  assert.equal(files().filter((f) => f.endsWith('.json') && f.includes('smime-keys')).length, 1)
  assert.equal((await api('DELETE', `/accounts/${encodeURIComponent(ME)}`)).status, 200)
  assert.equal(files().filter((f) => f.endsWith('.json') && f.includes('smime-keys')).length, 0)
})

test('no secret reached the log', () => {
  assert.doesNotMatch(logged.join('\n'), /file password|Passwort für|wrong secret|PRIVATE KEY|geheimer/)
})
