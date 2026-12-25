import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as openpgp from 'openpgp'

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-pgpbinding-'))
process.env.LEOPOSTA_DATA_DIR = DATA_DIR

const pgp = await import('./lib/pgp.js')
const { messageView } = await import('./lib/messageView.js')
const { findAttachment } = await import('./routes/mail.js')
const { coveredMessage } = await import('./lib/pgp.js')
const { parseMessageSource } = await import('./lib/attachments.js')
const { armoredBlock } = await import('./lib/armor.js')
const { findCalendarPart } = await import('./lib/invitation.js')
const { makeKey, signedEntity, multipartSigned, clearsigned, inlineEncrypted, pgpMimeEncrypted, encryptFile } = await import('./fixtures/pgpMail.js')

const acct = { id: 'acct-binding', email: 'max@example.test' }
const HEAD = { id: '1', from: 'Erika Muster', fromAddress: 'erika@example.test', to: [acct.email], cc: [], bcc: [], subject: 's', date: '2026-11-01T09:00:00.000Z', messageId: '' }
const mail = { from: 'erika@example.test', to: acct.email, subject: 's' }
const crlf = (...lines) => lines.join('\r\n')
const EVIL_HTML = crlf('Content-Type: text/html; charset=utf-8', '', '<p>EVIL pay to the new account</p>')
let erika, max

before(async () => {
  ;[erika, max] = await Promise.all([makeKey({ email: 'erika@example.test' }), makeKey({ email: acct.email })])
  await pgp.savePgp(acct, { privateAsc: max.privateKey, publicAsc: erika.publicKey })
})
after(() => fs.rmSync(DATA_DIR, { recursive: true, force: true }))

const view = (source) => messageView({ head: HEAD, source, flags: [], acct, folder: 'INBOX', uid: 1 })
const names = (list) => list.map((a) => a.filename)
const attachmentPart = (name, text) => crlf(`Content-Type: application/pdf; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, '', text)

function assertNoEvil(v) {
  assert.doesNotMatch(v.body + v.bodyHtml, /EVIL/, 'nothing unsigned in the body')
}

test('multipart/signed: a part appended to a signed mail is not shown as signed', async () => {
  const signed = await signedEntity(crlf('Content-Type: text/plain; charset=utf-8', '', 'Genuine text'), erika.privateKey)
  const clean = await view(multipartSigned(mail, signed))
  assert.equal(clean.pgp.verified, true)
  assert.equal(clean.body.trim(), 'Genuine text')
  assert.equal(clean.pgp.outside, undefined)
  assert.deepEqual(clean.attachments, [], 'signature.asc is hidden')

  const v = await view(multipartSigned(mail, signed, [EVIL_HTML, attachmentPart('evil.pdf', 'EVIL')]))
  assert.equal(v.pgp.verified, true, 'the signed part itself still verifies')
  assert.equal(v.body.trim(), 'Genuine text')
  assertNoEvil(v)
  assert.match(v.pgp.outside.text, /EVIL pay/)
  assert.doesNotMatch(v.pgp.outside.text, /Genuine/)
  assert.deepEqual(v.attachments.map((a) => [a.filename, a.outside]), [['evil.pdf', true]])
})

test('multipart/signed: a part in front of the signed one does not get the badge', async () => {
  const signed = await signedEntity(crlf('Content-Type: text/plain', '', 'Genuine text'), erika.privateKey)
  const v = await view(multipartSigned(mail, signed, [], [EVIL_HTML]))
  assert.ok(v.pgp.verified !== true || !/EVIL/.test(v.body + v.bodyHtml))
  assert.notEqual(v.pgp.verified, true)
})

test('multipart/signed: signed attachments, HTML and invitation come from the signed part; an unsigned file of the same name stays apart', async () => {
  const ics = (uid) => crlf('BEGIN:VCALENDAR', 'METHOD:REQUEST', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20261224T100000Z', 'DTEND:20261224T110000Z', 'ORGANIZER:mailto:erika@example.test', `ATTENDEE:mailto:${acct.email}`, `SUMMARY:${uid}`, 'END:VEVENT', 'END:VCALENDAR')
  const calendar = (uid) => crlf('Content-Type: text/calendar; method=REQUEST; charset=utf-8', '', ics(uid))
  const inner = (withCalendar) => crlf('Content-Type: multipart/mixed; boundary="in"', '', '--in', 'Content-Type: text/html; charset=utf-8', '', '<p>Genuine</p>', '--in', attachmentPart('plan.pdf', 'genuine plan'), ...(withCalendar ? ['--in', calendar('GENUINE')] : []), '--in--', '')
  const signed = await signedEntity(inner(false), erika.privateKey)
  const raw = multipartSigned(mail, signed, [attachmentPart('plan.pdf', 'EVIL plan'), calendar('EVIL')])
  const v = await view(raw)
  assert.equal(v.pgp.verified, true)
  assert.match(v.bodyHtml, /Genuine/)
  assertNoEvil(v)
  assert.equal(v.invitation, null, 'an unsigned invitation is not offered under the signature')
  const plans = v.attachments.filter((a) => a.filename === 'plan.pdf')
  assert.deepEqual(plans.map((a) => !!a.outside), [false, true])
  const parsed = await parseMessageSource(raw)
  const contents = []
  for (const a of plans) contents.push((await findAttachment(parsed, a.id, acct, raw)).att.content.toString().trim())
  assert.deepEqual(contents, ['genuine plan', 'EVIL plan'])
  assert.equal(findCalendarPart(await coveredMessage(parsed, raw)), null, 'the invitation route reads the same part as the view')

  const invited = await signedEntity(inner(true), erika.privateKey)
  const w = await view(multipartSigned(mail, invited, [calendar('EVIL')]))
  assert.equal(w.pgp.verified, true)
  assert.match(JSON.stringify(w.invitation), /GENUINE/)
})

test('multipart/signed: the signed bytes are checked as they are, also when they are not UTF-8', async () => {
  const entity = Buffer.from(crlf('Content-Type: text/plain; charset=iso-8859-1', 'Content-Transfer-Encoding: 8bit', '', 'Gr\xfc\xdfe'), 'latin1')
  const v = await view(multipartSigned(mail, await signedEntity(entity, erika.privateKey)))
  assert.equal(v.pgp.verified, true)
  assert.equal(v.body.trim(), 'Grüße')
})

test('multipart/signed: a changed signed part is reported as invalid', async () => {
  const signed = await signedEntity(crlf('Content-Type: text/plain', '', 'Genuine text'), erika.privateKey)
  const v = await view(Buffer.from(multipartSigned(mail, signed).toString('latin1').replace('Genuine', 'Tampered'), 'latin1'))
  assert.equal(v.pgp.verified, false)
  assert.match(v.body, /Tampered text/)
})

test('clearsigned mail is checked, and only the signed text is shown under the signature', async () => {
  const block = await clearsigned('Genuine Grüße\n- a dash line\nend', erika.privateKey)
  const plain = (text) => Buffer.from(crlf('From: erika@example.test', `To: ${acct.email}`, 'Subject: s', 'Content-Type: text/plain; charset=utf-8', '', text), 'utf-8')
  const clean = await view(plain(block))
  assert.equal(clean.pgp.signed, true)
  assert.equal(clean.pgp.verified, true)
  assert.equal(clean.body, 'Genuine Grüße\n- a dash line\nend')
  assert.equal(clean.pgp.outside, undefined)

  const around = await view(plain(`EVIL before\n${block}\nEVIL after`))
  assert.equal(around.pgp.verified, true)
  assertNoEvil(around)
  assert.match(around.pgp.outside.text, /EVIL before[\s\S]*EVIL after/)
  assert.doesNotMatch(around.pgp.outside.text, /BEGIN PGP/)

  const alternative = await view(Buffer.from(crlf('From: erika@example.test', `To: ${acct.email}`, 'Subject: s', 'Content-Type: multipart/alternative; boundary="alt"', '',
    '--alt', 'Content-Type: text/plain; charset=utf-8', '', block, '--alt', EVIL_HTML, '--alt--', ''), 'utf-8'))
  assert.equal(alternative.pgp.verified, true)
  assertNoEvil(alternative)
  assert.equal(alternative.pgp.outside.html, true, 'the reader is told that a formatted version was left out')

  const tampered = await view(plain(block.replace('Genuine', 'Tampered')))
  assert.equal(tampered.pgp.verified, false)
})

test('inline encrypted and signed: text around the block is not mixed into the decrypted text', async () => {
  const raw = (await inlineEncrypted({ ...mail, text: 'Genuine secret', publicKey: max.publicKey, signWith: erika.privateKey })).toString('utf-8')
  const { start, end } = armoredBlock(raw, 'MESSAGE')
  const clean = await view(Buffer.from(raw))
  assert.equal(clean.pgp.verified, true)
  assert.equal(clean.body, 'Genuine secret')
  assert.equal(clean.pgp.outside, undefined)

  const v = await view(Buffer.from(`${raw.slice(0, start)}EVIL before\r\n${raw.slice(start, end)}\r\nEVIL after${raw.slice(end)}`))
  assert.equal(v.pgp.decrypted, true)
  assert.equal(v.pgp.verified, true)
  assert.equal(v.body, 'Genuine secret')
  assertNoEvil(v)
  assert.match(v.pgp.outside.text, /EVIL before[\s\S]*EVIL after/)
})

test('PGP/MIME encrypted: added parts are marked, a file of the same name does not replace the decrypted one', async () => {
  const raw = (await pgpMimeEncrypted({ ...mail, text: 'Genuine secret', attachments: [{ filename: 'plan.pdf', content: 'genuine plan', contentType: 'application/pdf' }], publicKey: max.publicKey, signWith: erika.privateKey })).toString('utf-8')
  const close = raw.lastIndexOf('\r\n--', raw.length - 6)
  const boundary = raw.slice(close + 4, raw.indexOf('--\r\n', close + 4 + 10))
  const source = Buffer.from(`${raw.slice(0, close)}\r\n--${boundary}\r\n${EVIL_HTML}\r\n--${boundary}\r\n${attachmentPart('plan.pdf', 'EVIL plan')}${raw.slice(close)}`)
  const v = await view(source)
  assert.equal(v.pgp.verified, true)
  assert.equal(v.body.trim(), 'Genuine secret')
  assertNoEvil(v)
  assert.equal(v.pgp.outside.html, true, 'the reader is told that a formatted part was left out')
  assert.deepEqual(names(v.attachments), ['plan.pdf', 'plan.pdf'])
  assert.deepEqual(v.attachments.map((a) => !!a.outside), [false, true])
  const parsed = await parseMessageSource(source)
  assert.equal((await findAttachment(parsed, v.attachments[0].id, acct, source)).att.content.toString(), 'genuine plan')
})

test('a message that is not PGP is not touched', async () => {
  const v = await view(Buffer.from(crlf('From: erika@example.test', 'Content-Type: multipart/mixed; boundary="m"', '', '--m', 'Content-Type: text/plain', '', 'Hello', '--m', attachmentPart('a.pdf', 'x'), '--m--', '')))
  assert.equal(v.pgp, null)
  assert.equal(v.body.trim(), 'Hello')
  assert.deepEqual(v.attachments.map((a) => [a.id, a.outside]), [['0', undefined]])
})

test('the addresses of the signing key are returned, so a signature by somebody else can be told from one by the sender', async () => {
  const mallory = await makeKey({ email: 'Mallory@Example.test' })
  await pgp.savePgp(acct, { publicAsc: mallory.publicKey })
  const entity = crlf('Content-Type: text/plain', '', 'Genuine text')
  const by = async (key) => (await view(multipartSigned(mail, await signedEntity(entity, key.privateKey)))).pgp
  assert.deepEqual((await by(erika)).signerAddresses, ['erika@example.test'])
  const other = await by(mallory)
  assert.equal(other.verified, true)
  assert.deepEqual(other.signerAddresses, ['mallory@example.test'])
  const stranger = await by(await makeKey({ email: 'erika@example.test' }))
  assert.equal(stranger.verified, null)
  assert.deepEqual(stranger.signerAddresses, [], 'an unverified signature names nobody')

  const encrypted = await view(await inlineEncrypted({ ...mail, text: 'x', publicKey: max.publicKey, signWith: mallory.privateKey }))
  assert.deepEqual(encrypted.pgp.signerAddresses, ['mallory@example.test'])
  const file = await pgp.decryptFile(await encryptFile(Buffer.from('x'), max.publicKey, { signWith: mallory.privateKey }), acct)
  assert.deepEqual([file.verified, file.signerAddresses], [true, ['mallory@example.test']])
})

test('a user ID that the key did not certify itself does not count as an address of the signer', async () => {
  const mallory = await makeKey({ email: 'mallory@example.test' })
  const forged = await openpgp.readKey({ armoredKey: mallory.publicKey })
  forged.users.push((await openpgp.readKey({ armoredKey: erika.publicKey })).users[0])
  assert.equal((await openpgp.readKey({ armoredKey: forged.armor() })).users.length, 2, 'the forged user ID is in the key')
  await pgp.savePgp(acct, { publicAsc: forged.armor() })
  const v = await view(multipartSigned(mail, await signedEntity(crlf('Content-Type: text/plain', '', 'x'), mallory.privateKey)))
  assert.equal(v.pgp.verified, true)
  assert.deepEqual(v.pgp.signerAddresses, ['mallory@example.test'])
})
