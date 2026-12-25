import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import * as openpgp from 'openpgp'
import {
  attachmentAt,
  bodyStructureAttachments,
  contentDispositionHeader,
  isEncryptedFile,
  listAttachments,
  mergePgpAttachments,
  parseMessageSource,
  safeContentType
} from './attachments.js'

const structures = JSON.parse(
  fs.readFileSync(new URL('../fixtures/imapflow-bodystructure.json', import.meta.url), 'utf-8')
)

const crlf = (lines) => Buffer.from(lines.join('\r\n'), 'utf-8')

const MIXED = crlf([
  'From: a@example.test',
  'To: b@example.test',
  'Subject: files',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'see attached',
  '--b1',
  'Content-Type: application/pdf; name="report.pdf"',
  'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('%PDF-1.4 first').toString('base64'),
  '--b1',
  "Content-Type: application/octet-stream",
  "Content-Disposition: attachment; filename*=UTF-8''%C3%BCber.bin",
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from([0, 1, 2, 255, 254]).toString('base64'),
  '--b1',
  'Content-Type: application/octet-stream',
  'Content-Disposition: attachment',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('no name').toString('base64'),
  '--b1--',
  ''
])

test('parseMessageSource reads a Buffer and lists attachments in MIME order', async () => {
  const parsed = await parseMessageSource(MIXED)
  assert.equal(parsed.text.trim(), 'see attached')
  assert.equal(parsed.attachments.length, 3)
})

test('listAttachments gives each attachment a stable index id, a name and its size', async () => {
  const parsed = await parseMessageSource(MIXED)
  const list = listAttachments(parsed.attachments)
  assert.deepEqual(list.map((a) => a.id), ['0', '1', '2'])
  assert.deepEqual(list.map((a) => a.filename), ['report.pdf', 'über.bin', 'attachment-3'])
  assert.deepEqual(list.map((a) => a.size), ['%PDF-1.4 first'.length, 5, 'no name'.length])
  assert.equal(list[0].contentType, 'application/pdf')
  for (const a of list) assert.equal(typeof a.filename, 'string')
})

test('two attachments with the same file name get different ids', async () => {
  const raw = crlf([
    'Content-Type: multipart/mixed; boundary="b"', '',
    '--b', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="a.txt"', '', 'one',
    '--b', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="a.txt"', '', 'two',
    '--b--', ''
  ])
  const parsed = await parseMessageSource(raw)
  const list = listAttachments(parsed.attachments)
  assert.deepEqual(list.map((a) => a.id), ['0', '1'])
  assert.equal(attachmentAt(parsed.attachments, '1').content.toString().trim(), 'two')
})

test('attachmentAt returns the bytes of the attachment at that index', async () => {
  const parsed = await parseMessageSource(MIXED)
  assert.equal(attachmentAt(parsed.attachments, '0').content.toString(), '%PDF-1.4 first')
  assert.deepEqual([...attachmentAt(parsed.attachments, '1').content], [0, 1, 2, 255, 254])
})

test('attachmentAt rejects anything that is not an in-range index', async () => {
  const parsed = await parseMessageSource(MIXED)
  for (const id of ['3', '99', '-1', '1.5', '01', '', 'abc', '1e1', ' 1', '0x1', '99999999999', undefined, null, 1]) {
    assert.equal(attachmentAt(parsed.attachments, id), null, `id ${JSON.stringify(id)}`)
  }
})

test('bodyStructureAttachments finds attachments in ImapFlow body structures', () => {
  const found = bodyStructureAttachments(structures.mixed)
  assert.deepEqual(
    found.map((a) => [a.filename, a.contentType, a.size]),
    [['report.pdf', 'application/pdf', 4096], ['logo.png', 'image/png', 100], ['fwd.eml', 'message/rfc822', 900]]
  )
  assert.equal(found[1].contentId, '<cid1>')
})

test('bodyStructureAttachments does not look inside an attached message', () => {
  const names = bodyStructureAttachments(structures.mixed).map((a) => a.filename)
  assert.ok(!names.includes('inner.zip'))
})

test('bodyStructureAttachments gives list entries no download id', () => {
  for (const a of bodyStructureAttachments(structures.mixed)) assert.equal('id' in a, false)
})

test('bodyStructureAttachments sees no attachment in plain or alternative mail', () => {
  assert.deepEqual(bodyStructureAttachments(structures.plain), [])
  assert.deepEqual(bodyStructureAttachments(structures.alternative), [])
  assert.deepEqual(bodyStructureAttachments(undefined), [])
  assert.deepEqual(bodyStructureAttachments(null), [])
})

test('bodyStructureAttachments accepts a name from Content-Type and an unnamed attachment disposition', () => {
  const found = bodyStructureAttachments(structures.legacy)
  assert.deepEqual(found.map((a) => a.filename), ['old.bin', 'attachment'])
})

test('bodyStructureAttachments counts an unnamed attached message, as mailparser does', () => {
  const tree = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/plain', size: 3 },
      { part: '2', type: 'message/rfc822', size: 44 }
    ]
  }
  assert.deepEqual(bodyStructureAttachments(tree).map((a) => a.contentType), ['message/rfc822'])
})

test('bodyStructureAttachments handles a message that is one attachment part', () => {
  const single = {
    type: 'application/pdf', size: 10, disposition: 'attachment',
    dispositionParameters: { filename: 'one.pdf' }
  }
  assert.deepEqual(bodyStructureAttachments(single).map((a) => a.filename), ['one.pdf'])
})

test('contentDispositionHeader keeps a plain ASCII name readable', () => {
  assert.equal(contentDispositionHeader('report.pdf'), 'attachment; filename="report.pdf"')
})

test('contentDispositionHeader sends non-ASCII names as RFC 5987 with an ASCII fallback', () => {
  assert.equal(
    contentDispositionHeader('Überblick (final).pdf'),
    "attachment; filename=\"_berblick (final).pdf\"; filename*=UTF-8''%C3%9Cberblick%20%28final%29.pdf"
  )
})

test('contentDispositionHeader never shows percent escapes in the quoted name', () => {
  assert.doesNotMatch(contentDispositionHeader('über.pdf'), /filename="[^"]*%/)
})

test('contentDispositionHeader neutralises quotes, backslashes, separators and header injection', () => {
  assert.equal(
    contentDispositionHeader('a"b\\c.txt'),
    "attachment; filename=\"a_b_c.txt\"; filename*=UTF-8''a%22b_c.txt"
  )
  assert.equal(contentDispositionHeader('../../etc/passwd'), 'attachment; filename=".._.._etc_passwd"')
  const injected = contentDispositionHeader('x\r\nSet-Cookie: a=b.txt')
  assert.doesNotMatch(injected, /[\r\n]/)
  assert.doesNotThrow(() => http.validateHeaderValue('Content-Disposition', injected))
  assert.equal(contentDispositionHeader('a;b.txt'), 'attachment; filename="a;b.txt"')
})

test('contentDispositionHeader falls back to a generic name and bounds the length', () => {
  for (const empty of ['', '   ', undefined, null, '\r\n']) {
    assert.equal(contentDispositionHeader(empty), 'attachment; filename="attachment"')
  }
  const header = contentDispositionHeader('x'.repeat(5000) + '.pdf')
  assert.ok(header.length < 600, `header is ${header.length} chars`)
})

test('safeContentType passes a plain type/subtype and refuses everything else', () => {
  assert.equal(safeContentType('application/pdf'), 'application/pdf')
  assert.equal(safeContentType('IMAGE/PNG'), 'image/png')
  assert.equal(safeContentType('text/plain; charset=utf-8'), 'text/plain')
  for (const bad of ['', undefined, null, 'pdf', 'text/html\r\nX-A: b', 'a/b/c', 'text/<script>', 42]) {
    assert.equal(safeContentType(bad), 'application/octet-stream', JSON.stringify(bad))
  }
})

test('mergePgpAttachments lists the protected attachments first and marks the others as outside, also with the same name', () => {
  const own = [{ id: '0', filename: 'a.pdf', size: 1 }]
  const pgp = [
    { id: 'a.pdf', filename: 'a.pdf', size: 1 },
    { id: 'b.txt', filename: 'b.txt', size: 2, contentType: 'text/plain' }
  ]
  const merged = mergePgpAttachments(own, pgp)
  assert.deepEqual(merged.map((a) => a.filename), ['a.pdf', 'b.txt', 'a.pdf'])
  assert.deepEqual(merged.map((a) => a.id), ['pgp-0', 'pgp-1', '0'], 'index in the decrypted message, so the download route finds it')
  assert.deepEqual(merged.map((a) => a.outside), [undefined, undefined, true])
  assert.deepEqual(mergePgpAttachments(own, undefined), [{ ...own[0], outside: true }])
})

test('contentDispositionHeader survives a lone surrogate and drops bidi controls', () => {
  const lone = contentDispositionHeader('a\ud800b.pdf')
  assert.doesNotThrow(() => http.validateHeaderValue('Content-Disposition', lone))
  assert.match(lone, /filename\*=UTF-8''a%EF%BF%BDb\.pdf/)
  const bidi = contentDispositionHeader('invoice\u202Efdp.exe')
  assert.equal(bidi, 'attachment; filename="invoicefdp.exe"')
})

const RELATED = crlf([
  'From: a@example.test',
  'Subject: logo',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="m"',
  '',
  '--m',
  'Content-Type: multipart/related; boundary="r"',
  '',
  '--r',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p><img src="cid:logo@x"></p>',
  '--r',
  'Content-Type: image/png; name="logo.png"',
  'Content-ID: <logo@x>',
  'Content-Disposition: inline; filename="logo.png"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('png').toString('base64'),
  '--r--',
  '--m',
  'Content-Type: application/pdf; name="real.pdf"',
  'Content-Disposition: attachment; filename="real.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('%PDF').toString('base64'),
  '--m--',
  ''
])

test('an image embedded in the HTML body is marked inline; a real attachment is not', async () => {
  const parsed = await parseMessageSource(RELATED)
  assert.ok(parsed.html.includes('data:image/png;base64,'), 'mailparser inlines the cid image')
  const list = listAttachments(parsed.attachments)
  assert.deepEqual(list.map((a) => [a.id, a.filename, a.inline ?? false]), [['0', 'logo.png', true], ['1', 'real.pdf', false]])
})

test('bodyStructureAttachments does not count an image embedded in multipart/related', () => {
  const root = {
    type: 'multipart/mixed',
    childNodes: [
      { type: 'multipart/related', childNodes: [
        { part: '1.1', type: 'text/html' },
        { part: '1.2', type: 'image/png', id: '<logo@x>', disposition: 'inline', dispositionParameters: { filename: 'logo.png' } }
      ] },
      { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'real.pdf' } }
    ]
  }
  assert.deepEqual(bodyStructureAttachments(root).map((a) => a.filename), ['real.pdf'])
})

const WRONG_BOUNDARY = crlf([
  'From: a@example.test', 'Subject: wrong boundary', 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed;', '\tboundary="declared"', '',
  '--other', 'Content-Type: text/plain', '', 'Visible despite the wrong boundary.',
  '--other', 'Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename="f.bin"', '', 'xyz',
  '--other--', ''
])

test('a multipart whose parts use an undeclared boundary still shows its text and attachments', async () => {
  const parsed = await parseMessageSource(WRONG_BOUNDARY)
  assert.equal(parsed.text.trim(), 'Visible despite the wrong boundary.')
  assert.deepEqual(parsed.attachments.map((a) => a.filename), ['f.bin'])
  assert.equal(listAttachments((await parseMessageSource(WRONG_BOUNDARY)).attachments)[0].id, '0')
})

test('a well-formed multipart with only a preamble is not rewritten', async () => {
  const raw = crlf(['Content-Type: multipart/mixed; boundary="b"', '', 'just a preamble', '--b--', ''])
  const parsed = await parseMessageSource(raw)
  assert.ok(!parsed.text)
})

const pgpFixtures = (async () => {
  const { privateKey, publicKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ email: 'erika@example.test' }], format: 'object' })
  const message = await openpgp.createMessage({ binary: new Uint8Array([37, 80, 68, 70, 45, 1, 2, 3]) })
  const armored = await openpgp.encrypt({ message, encryptionKeys: publicKey })
  const binary = Buffer.from(await openpgp.encrypt({ message, encryptionKeys: publicKey, format: 'binary' }))
  const symmetric = Buffer.from(await openpgp.encrypt({ message, passwords: ['pw'], format: 'binary' }))
  const signature = await openpgp.sign({ message, signingKeys: privateKey, detached: true })
  return { armored, binary, symmetric, signature, publicArmored: publicKey.armor() }
})()

test('isEncryptedFile: an armored PGP MESSAGE is encrypted, whatever its name', async () => {
  const { armored } = await pgpFixtures
  assert.equal(isEncryptedFile({ filename: 'encrypted.asc', content: Buffer.from(armored) }), true)
  assert.equal(isEncryptedFile({ filename: 'notes', content: Buffer.from('\r\n  ' + armored) }), true)
  assert.equal(isEncryptedFile({ filename: 'x.asc', content: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(armored)]) }), true, 'a UTF-8 BOM is allowed')
})

test('isEncryptedFile: binary OpenPGP (public-key or password) is encrypted when named .gpg/.pgp/.asc', async () => {
  const { binary, symmetric } = await pgpFixtures
  assert.equal(isEncryptedFile({ filename: 'report.pdf.gpg', content: binary }), true)
  assert.equal(isEncryptedFile({ filename: 'REPORT.PGP', content: binary }), true)
  assert.equal(isEncryptedFile({ filename: 'x.asc', content: symmetric }), true)
  assert.equal(isEncryptedFile({ filename: 'report.bin', content: binary }), false, 'binary needs the extension')
})

test('isEncryptedFile: signatures, keys, the PGP/MIME control part and ordinary files are not encrypted', async () => {
  const { signature, publicArmored } = await pgpFixtures
  assert.equal(isEncryptedFile({ filename: 'signature.asc', content: Buffer.from(signature) }), false)
  assert.equal(isEncryptedFile({ filename: 'key.asc', content: Buffer.from(publicArmored) }), false)
  assert.equal(isEncryptedFile({ filename: '', content: Buffer.from('Version: 1\r\n') }), false)
  assert.equal(isEncryptedFile({ filename: 'a.pdf', content: Buffer.from('%PDF-1.4') }), false)
  assert.equal(isEncryptedFile({ filename: 'a.gpg', content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }), false, 'a PNG renamed .gpg: first packet is no session key')
  assert.equal(isEncryptedFile({ filename: 'a.gpg', content: Buffer.alloc(0) }), false)
  assert.equal(isEncryptedFile({ filename: 'a.gpg' }), false)
})

test('listAttachments marks encrypted files, and only those', async () => {
  const { armored } = await pgpFixtures
  const list = listAttachments([
    { filename: 'secret.txt.asc', contentType: 'application/pgp-encrypted', content: Buffer.from(armored) },
    { filename: 'plain.txt', contentType: 'text/plain', content: Buffer.from('hi') }
  ])
  assert.equal(list[0].encrypted, true)
  assert.equal('encrypted' in list[1], false)
})

test('the calendar part of an invitation is not a download; an .ics file with a name is', () => {
  const ics = Buffer.from('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')
  const [part, file] = listAttachments([
    { contentType: 'text/calendar', content: ics, contentDisposition: 'inline' },
    { contentType: 'text/calendar', filename: 'invite.ics', content: ics, contentDisposition: 'attachment' }
  ])
  assert.equal(part.inline, true)
  assert.equal(file.inline, undefined)
  assert.equal(file.id, '1')
})

test('attachment names lose bidirectional and control characters wherever they are listed', () => {
  const spoof = 'invoice\u202Efdp\u2066\u200F\u0007\u0085.exe'
  const clean = 'invoicefdp.exe'
  assert.equal(listAttachments([{ filename: spoof }])[0].filename, clean)
  const tree = { type: 'multipart/mixed', childNodes: [{ type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: spoof } }] }
  assert.equal(bodyStructureAttachments(tree)[0].filename, clean)
  assert.equal(mergePgpAttachments([], [{ filename: spoof }])[0].filename, clean)
  const both = mergePgpAttachments([{ id: '0', filename: clean }], [{ filename: spoof }])
  assert.deepEqual(both.map((a) => [a.id, a.filename, !!a.outside]), [['pgp-0', clean, false], ['0', clean, true]])
})
