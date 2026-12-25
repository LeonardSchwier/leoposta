import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

const TOKEN = 'pgpfiles-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgpfiles-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { getPoolFor } = await import('./lib/imap.js')
const pgp = await import('./lib/pgp.js')
const { parseMessageSource } = await import('./lib/attachments.js')
const { makeKey, encryptFile, withAttachments, encryptedAscWrapper, pgpMimeEncrypted, inlineEncrypted } = await import('./fixtures/pgpMail.js')

const EMAIL = 'erika@example.test'
const authed = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
const PASS = 'Passphrase für Tests'
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(4000), Buffer.from([0, 255, 254, 13, 10])])
let acct, me, other, server, base

before(async () => {
  state.accounts = [{ id: 'acct-files', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x' }]
  state.rules = []
  acct = state.accounts[0]
  ;[me, other] = await Promise.all([makeKey({ email: EMAIL, passphrase: PASS }), makeKey({ email: 'max@example.test' })])
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

async function useKey({ locked = false } = {}) {
  await pgp.deletePgp(acct)
  await pgp.pgpLock()
  await pgp.savePgp(acct, { privateAsc: me.privateKey, passphrase: locked ? undefined : PASS })
}

test('decryptFile: a binary .gpg file comes back with its exact bytes and literal file name', async () => {
  await useKey()
  const r = await pgp.decryptFile(await encryptFile(PDF, me.publicKey, { filename: 'report.pdf' }), acct)
  assert.equal(r.decrypted, true)
  assert.ok(Buffer.from(r.data).equals(PDF), 'bytes unchanged (no UTF-8 round trip)')
  assert.equal(r.filename, 'report.pdf')
})

test('decryptFile: an armored .asc file decrypts too, also behind a second encryption layer', async () => {
  await useKey()
  const r = await pgp.decryptFile(await encryptFile(Buffer.from('Grüße ✓'), me.publicKey, { armor: true }), acct)
  assert.equal(r.decrypted, true)
  assert.equal(Buffer.from(r.data).toString('utf-8'), 'Grüße ✓')
  const inner = await encryptFile(Buffer.from('tief drin'), me.publicKey, { armor: true })
  const outer = await encryptFile(inner, me.publicKey, { armor: true })
  const n = await pgp.decryptFile(outer, acct)
  assert.equal(Buffer.from(n.data).toString('utf-8'), 'tief drin')
})

test('decryptFile: locked key, no key, and a file for someone else are errors, not plaintext', async () => {
  const file = await encryptFile(PDF, me.publicKey)
  await useKey({ locked: true })
  assert.deepEqual(await pgp.decryptFile(file, acct), { decrypted: false, error: 'pgp_locked' })
  await pgp.deletePgp(acct)
  assert.deepEqual(await pgp.decryptFile(file, acct), { decrypted: false, error: 'pgp_no_key' })
  await useKey()
  const forOther = await pgp.decryptFile(await encryptFile(PDF, other.publicKey), acct)
  assert.equal(forOther.decrypted, false)
  assert.equal(forOther.error, 'pgp_wrong_key', 'names the cause: encrypted to a key the account does not have')
  const damaged = await pgp.decryptFile(Buffer.from('-----BEGIN PGP MESSAGE-----\n\nAAAA\n-----END PGP MESSAGE-----\n'), acct)
  assert.equal(damaged.error, 'pgp_decrypt_failed')
})

test('decryptedFileInfo: name without .asc/.gpg/.pgp, type from its extension', async () => {
  const f = await pgp.decryptedFileInfo('Report.PDF.gpg', '', PDF)
  assert.deepEqual([f.filename, f.contentType], ['Report.PDF', 'application/pdf'])
  assert.ok(f.data.equals(PDF))
})

test('decryptedFileInfo: without an extension, the literal name, then the bytes decide', async () => {
  assert.deepEqual(pick(await pgp.decryptedFileInfo('x.asc', 'photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]))), ['x.jpg', 'image/jpeg'])
  assert.deepEqual(pick(await pgp.decryptedFileInfo('scan.gpg', '', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))), ['scan.png', 'image/png'])
  assert.deepEqual(pick(await pgp.decryptedFileInfo('doc.pgp', '', PDF)), ['doc.pdf', 'application/pdf'])
  assert.deepEqual(pick(await pgp.decryptedFileInfo('notes.asc', '', Buffer.from('Grüße\n'))), ['notes.txt', 'text/plain'])
  assert.deepEqual(pick(await pgp.decryptedFileInfo('blob.gpg', '', Buffer.from([0, 1, 2, 0xff]))), ['blob', 'application/octet-stream'])
  assert.deepEqual(pick(await pgp.decryptedFileInfo('.asc', '', Buffer.from('a'))), ['decrypted.txt', 'text/plain'])
})

test('decryptedFileInfo: a PGP/MIME entity becomes its readable text', async () => {
  const entity = 'Content-Type: multipart/alternative; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nDer Klartext ✓\r\n--b\r\nContent-Type: text/html\r\n\r\n<p>Der Klartext</p>\r\n--b--\r\n'
  const f = await pgp.decryptedFileInfo('encrypted.asc', '', Buffer.from(entity))
  assert.deepEqual(pick(f), ['encrypted.txt', 'text/plain'])
  assert.equal(f.data.toString('utf-8').trim(), 'Der Klartext ✓')
})

const pick = (f) => [f.filename, f.contentType]

test('a mail that only wraps encrypted.asc (empty or boilerplate text) is decrypted as the message', async () => {
  await useKey()
  for (const outerText of ['', 'This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)']) {
    const raw = await encryptedAscWrapper({ from: 'max@example.test', to: EMAIL, subject: 'w', text: 'Inhalt im Umschlag', attachments: [{ filename: 'plan.txt', content: 'Plan', contentType: 'text/plain' }], publicKey: me.publicKey, outerText })
    const parsed = await parseMessageSource(raw)
    const payload = pgp.findPgpPayload(parsed, raw)
    assert.ok(payload, `payload found for outer text ${JSON.stringify(outerText)}`)
    const idx = parsed.attachments.findIndex((a) => a.filename === 'encrypted.asc')
    assert.deepEqual(payload.hide, [idx])
    const r = await pgp.processPgp(payload, acct)
    assert.equal(r.decrypted, true)
    assert.equal(r.text.trim(), 'Inhalt im Umschlag')
    assert.deepEqual(r.attachments.map((a) => a.filename), ['plan.txt'])
  }
})

test('an encrypted.asc next to a real text is not taken as the message (the text would be lost)', async () => {
  await useKey()
  const raw = await encryptedAscWrapper({ from: 'max@example.test', to: EMAIL, subject: 'w', text: 'x', publicKey: me.publicKey, outerText: 'Hallo Erika, anbei die verschlüsselte Datei. Viele Grüße, Max' })
  assert.equal(pgp.findPgpPayload(await parseMessageSource(raw), raw), null)
})

test('an encrypted file typed application/pgp-encrypted is not mistaken for a PGP/MIME control part', async () => {
  await useKey()
  const raw = await withAttachments({
    from: 'max@example.test', to: EMAIL, subject: 'typed', text: 'Anbei die Notiz.',
    attachments: [{ filename: 'notes.txt.asc', content: await encryptFile(Buffer.from('Notiz'), me.publicKey, { armor: true }), contentType: 'application/pgp-encrypted' }]
  })
  assert.equal(pgp.findPgpPayload(await parseMessageSource(raw), raw), null, 'the sender\'s text and the file both stay')
})

test('a mangled PGP/MIME mail (control part kept, multipart/mixed) still decrypts', async () => {
  await useKey()
  const raw = Buffer.from((await pgpMimeEncrypted({ from: 'max@example.test', to: EMAIL, subject: 'm', text: 'mangled ok', publicKey: me.publicKey }))
    .toString('utf-8').replace(/multipart\/encrypted; protocol="application\/pgp-encrypted";/, 'multipart/mixed;'))
  const payload = pgp.findPgpPayload(await parseMessageSource(raw), raw)
  assert.equal(payload.hide.length, 2)
  assert.equal((await pgp.processPgp(payload, acct)).text.trim(), 'mangled ok')
})

function useMessages(messages) {
  const client = {
    usable: true,
    authenticated: 'tester',
    mailbox: { exists: messages.length, unseen: 0 },
    async getMailboxLock(p) { return { path: p, release() {} } },
    async fetchOne(range, query, opts) {
      const m = opts?.uid ? messages.find((x) => x.uid === Number(range)) : null
      return m ? { ...m } : false
    },
    async messageFlagsAdd() { return true },
    async noop() {},
    logout() { return Promise.resolve() }
  }
  const pool = getPoolFor(acct)
  pool.client = client
  pool.connectP = null
}

function stored(uid, source) {
  return {
    uid, source, flags: new Set(['\\Seen']), internalDate: new Date('2026-11-01T10:00:00Z'),
    envelope: { date: new Date('2026-11-01T09:00:00Z'), subject: `S${uid}`, from: [{ name: 'Max', address: 'max@example.test' }], to: [{ address: EMAIL }] }
  }
}

const getMessage = async (uid) => (await fetch(`${base}/api/message/${uid}?folder=INBOX`, { headers: authed })).json()
async function decrypted(uid, attId) {
  const res = await fetch(`${base}/api/message/${uid}/attachment/${encodeURIComponent(attId)}/decrypted?folder=INBOX`, { headers: authed })
  const bytes = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, bytes, json: () => JSON.parse(bytes.toString('utf-8')) }
}

async function caseBMail() {
  return withAttachments({
    from: 'max@example.test', to: EMAIL, subject: 'files', text: 'Anbei.',
    attachments: [
      { filename: 'report.pdf.gpg', content: await encryptFile(PDF, me.publicKey, { filename: 'report.pdf' }), contentType: 'application/octet-stream' },
      { filename: 'notes.txt.asc', content: await encryptFile(Buffer.from('Notiz ✓'), me.publicKey, { armor: true }), contentType: 'application/pgp-encrypted' },
      { filename: 'plain.txt', content: 'offen', contentType: 'text/plain' },
      { filename: 'for-someone-else.gpg', content: await encryptFile(PDF, other.publicKey), contentType: 'application/octet-stream' }
    ]
  })
}

test('GET /message lists encrypted files with encrypted: true; the wrapper mail opens decrypted', async () => {
  await useKey()
  const wrapper = await encryptedAscWrapper({ from: 'max@example.test', to: EMAIL, subject: 'w', text: 'Umschlag-Inhalt', publicKey: me.publicKey })
  useMessages([stored(1, await caseBMail()), stored(2, wrapper)])
  const m = await getMessage(1)
  assert.deepEqual(m.attachments.map((a) => [a.filename, a.encrypted === true]), [
    ['report.pdf.gpg', true], ['notes.txt.asc', true], ['plain.txt', false], ['for-someone-else.gpg', true]
  ])
  const w = await getMessage(2)
  assert.equal(w.pgp.decrypted, true)
  assert.equal(w.body.trim(), 'Umschlag-Inhalt')
  assert.equal(w.attachments.some((a) => a.filename === 'encrypted.asc'), false)
})

test('GET …/decrypted serves the plaintext with a decrypted name, a sniffed type and the download hardening', async () => {
  await useKey()
  useMessages([stored(1, await caseBMail())])
  const pdf = await decrypted(1, '0')
  assert.equal(pdf.status, 200)
  assert.ok(pdf.bytes.equals(PDF))
  assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  assert.equal(pdf.headers.get('content-disposition'), 'attachment; filename="report.pdf"')
  assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff')
  assert.match(pdf.headers.get('content-security-policy'), /^sandbox\b/)
  assert.match(pdf.headers.get('cache-control'), /no-store/)
  const txt = await decrypted(1, '1')
  assert.equal(txt.status, 200)
  assert.equal(txt.bytes.toString('utf-8'), 'Notiz ✓')
  assert.equal(txt.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(txt.headers.get('content-disposition'), 'attachment; filename="notes.txt"')
})

test('GET …/decrypted: 423 locked, 409 no key, 422 not for this key, 400 not encrypted, 404 unknown', async () => {
  useMessages([stored(1, await caseBMail())])
  await useKey({ locked: true })
  let r = await decrypted(1, '0')
  assert.deepEqual([r.status, r.json().error], [423, 'pgp_locked'])
  await pgp.deletePgp(acct)
  r = await decrypted(1, '0')
  assert.deepEqual([r.status, r.json().error], [409, 'pgp_no_key'])
  await useKey()
  r = await decrypted(1, '3')
  assert.deepEqual([r.status, r.json().error], [422, 'pgp_wrong_key'])
  assert.equal(r.json().keyIds.length, 1, 'names the key the file is encrypted to')
  r = await decrypted(1, '2')
  assert.deepEqual([r.status, r.json().error], [400, 'not_encrypted'])
  r = await decrypted(1, '9')
  assert.equal(r.status, 404)
  r = await decrypted(5, '0')
  assert.equal(r.status, 404)
})

test('an encrypted file inside a decrypted PGP/MIME mail is marked and decrypts by its pgp-<n> id', async () => {
  await useKey()
  const raw = await pgpMimeEncrypted({
    from: 'max@example.test', to: EMAIL, subject: 'nested', text: 'innen',
    attachments: [{ filename: 'scan.pdf.gpg', content: await encryptFile(PDF, me.publicKey), contentType: 'application/octet-stream' }],
    publicKey: me.publicKey
  })
  useMessages([stored(3, raw)])
  const m = await getMessage(3)
  const att = m.attachments.find((a) => a.filename === 'scan.pdf.gpg')
  assert.equal(att.id, 'pgp-0')
  assert.equal(att.encrypted, true)
  const r = await decrypted(3, 'pgp-0')
  assert.equal(r.status, 200)
  assert.ok(r.bytes.equals(PDF))
  assert.equal(r.headers.get('content-type'), 'application/pdf')
})

test('an inline-encrypted body is unchanged by the new rules', async () => {
  await useKey()
  useMessages([stored(4, await inlineEncrypted({ from: 'max@example.test', to: EMAIL, subject: 'i', text: 'inline bleibt', publicKey: me.publicKey }))])
  const m = await getMessage(4)
  assert.equal(m.body.trim(), 'inline bleibt')
})

async function info(uid, attId) {
  const res = await fetch(`${base}/api/message/${uid}/attachment/${encodeURIComponent(attId)}/decrypted/info?folder=INBOX`, { headers: authed })
  return { status: res.status, body: await res.json() }
}

test('decryptFile reports the signature: verified with a known key, unknown without, none when unsigned', async () => {
  await useKey()
  const signer = await makeKey({ email: 'max@example.test' })
  const signed = await encryptFile(PDF, me.publicKey, { signWith: signer.privateKey })
  let r = await pgp.decryptFile(signed, acct)
  assert.deepEqual([r.signed, r.verified], [true, null], 'unknown signer: signed, not verifiable')
  assert.match(r.signer, /^[0-9a-f]{16}$/)
  await pgp.savePgp(acct, { publicAsc: signer.publicKey })
  r = await pgp.decryptFile(signed, acct)
  assert.deepEqual([r.signed, r.verified], [true, true])
  r = await pgp.decryptFile(await encryptFile(PDF, me.publicKey), acct)
  assert.deepEqual([r.signed, r.verified], [false, null])
  await pgp.deletePublicKeys()
})

test('GET …/decrypted/info: name, type, size, signature and the inner parts of a MIME entity; ?part=n serves one', async () => {
  await useKey()
  const signer = await makeKey({ email: 'max@example.test' })
  await pgp.savePgp(acct, { publicAsc: signer.publicKey })
  const plan = Buffer.concat([Buffer.from('Plan ✓ '), crypto.randomBytes(64)])
  const raw = await encryptedAscWrapper({
    from: 'max@example.test', to: EMAIL, subject: 'w', text: 'Innen-Text', publicKey: me.publicKey, signWith: signer.privateKey,
    outerText: 'Hallo Erika, die verschlüsselte Nachricht hängt an. Viele Grüße, Max',
    attachments: [{ filename: 'plan.bin', content: plan, contentType: 'application/octet-stream' }]
  })
  useMessages([stored(6, raw), stored(1, await caseBMail())])
  const m = await getMessage(6)
  const att = m.attachments.find((a) => a.filename === 'encrypted.asc')
  assert.equal(att.encrypted, true)

  const i = await info(6, att.id)
  assert.equal(i.status, 200)
  assert.deepEqual([i.body.filename, i.body.contentType, i.body.signed, i.body.verified], ['encrypted.txt', 'text/plain', true, true])
  assert.deepEqual(i.body.parts, [{ id: '0', filename: 'plan.bin', contentType: 'application/octet-stream', size: plan.length }])

  const text = await decrypted(6, att.id)
  assert.equal(text.bytes.toString('utf-8').trim(), 'Innen-Text')
  const res = await fetch(`${base}/api/message/6/attachment/${att.id}/decrypted?folder=INBOX&part=0`, { headers: authed })
  assert.equal(res.status, 200)
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(plan))
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="plan.bin"')
  assert.match(res.headers.get('content-security-policy'), /^sandbox\b/)

  for (const bad of ['1', '-1', 'x', '99999999']) {
    const r = await fetch(`${base}/api/message/6/attachment/${att.id}/decrypted?folder=INBOX&part=${bad}`, { headers: authed })
    assert.equal(r.status, 404, `part=${bad}`)
  }

  const pdfInfo = await info(1, '0')
  assert.deepEqual([pdfInfo.body.filename, pdfInfo.body.contentType, pdfInfo.body.size, pdfInfo.body.signed, pdfInfo.body.parts], ['report.pdf', 'application/pdf', PDF.length, false, []])
  await useKey({ locked: true })
  assert.deepEqual([(await info(1, '0')).status, (await info(1, '0')).body.error], [423, 'pgp_locked'])
  await pgp.deletePublicKeys()
})

test('decrypted attachment names are shown without bidirectional override characters', async () => {
  await useKey()
  const spoof = 'invoice\u202Efdp.exe'
  const raw = await encryptedAscWrapper({
    from: 'max@example.test', to: EMAIL, subject: 'w', text: 'Innen', publicKey: me.publicKey,
    outerText: 'Hallo Erika, die verschlüsselte Nachricht hängt an.',
    attachments: [{ filename: spoof, content: 'x', contentType: 'application/octet-stream' }]
  })
  const lone = await encryptFile(Buffer.from('Notiz'), me.publicKey, { armor: true })
  const { default: MailComposer } = await import('nodemailer/lib/mail-composer/index.js')
  const bare = await new MailComposer({ from: 'max@example.test', to: EMAIL, subject: 'b', text: 'Hallo', attachments: [{ filename: `${spoof}.asc`, content: lone, contentType: 'application/pgp-encrypted' }] }).compile().build()
  useMessages([stored(8, raw), stored(9, bare)])
  const wrapped = (await getMessage(8)).attachments.find((a) => a.filename === 'encrypted.asc')
  assert.deepEqual((await info(8, wrapped.id)).body.parts.map((p) => p.filename), ['invoicefdp.exe'])
  const file = (await getMessage(9)).attachments.find((a) => a.encrypted)
  assert.equal(file.filename, 'invoicefdp.exe.asc')
  assert.equal((await info(9, file.id)).body.filename, 'invoicefdp.exe')
})
