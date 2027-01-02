import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { headOfFetch, headOfEntry, messageView } from './messageView.js'
import { listEntry } from './messageEntry.js'

const acct = { email: 'max@example.test' }
const raw = Buffer.from([
  'From: Erika Muster <erika@example.test>', 'To: max@example.test', 'Cc: cc@example.test',
  'Subject: Hello', 'Message-ID: <a@example.test>', 'References: <r1@example.test>',
  'Reply-To: Support <support@example.test>', 'Date: Fri, 01 Mar 2024 09:00:00 +0000',
  'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
  '--b', 'Content-Type: text/plain; charset=utf-8', '', 'Plain body', '--b',
  'Content-Type: application/pdf; name="a.pdf"', 'Content-Disposition: attachment; filename="a.pdf"',
  'Content-Transfer-Encoding: base64', '', 'JVBERi0=', '--b--', ''].join('\r\n'))

const fetched = {
  uid: 7, flags: new Set(['\\Seen']), internalDate: new Date('2024-03-01T10:00:00Z'),
  envelope: { subject: 'Hello', date: new Date('2024-03-01T09:00:00Z'), messageId: '<a@example.test>',
    from: [{ name: 'Erika Muster', address: 'erika@example.test' }], to: [{ address: 'max@example.test' }], cc: [{ address: 'cc@example.test' }] },
}

test('a message is shown with text, attachments, reply-to, references and the Message-ID', async () => {
  const v = await messageView({ head: headOfFetch(fetched), source: raw, flags: ['\\Seen'], acct, folder: 'INBOX', uid: 7 })
  assert.equal(v.id, '7')
  assert.equal(v.from, 'Erika Muster')
  assert.deepEqual(v.to, ['max@example.test'])
  assert.deepEqual(v.cc, ['cc@example.test'])
  assert.equal(v.subject, 'Hello')
  assert.match(v.body, /Plain body/)
  assert.deepEqual(v.attachments.map((a) => a.filename), ['a.pdf'])
  assert.equal(v.messageId, '<a@example.test>')
  assert.deepEqual(v.references, ['<r1@example.test>'])
  assert.deepEqual(v.replyTo, ['"Support" <support@example.test>'])
  assert.equal(v.folder, 'INBOX')
  assert.equal(v.date, '2024-03-01T09:00:00.000Z')
})

test('the head built from a stored list entry equals the head built from the fetch', () => {
  const { entry } = listEntry(fetched, 'INBOX')
  assert.deepEqual(headOfEntry(entry, '<a@example.test>'), headOfFetch(fetched))
})

test('a source that cannot be parsed is shown as text instead of failing', async () => {
  const v = await messageView({ head: headOfFetch(fetched), source: Buffer.from('not a mail at all'), flags: [], acct, folder: 'INBOX', uid: 7 })
  assert.equal(typeof v.body, 'string')
})

test('without a Message-ID the invitation digest follows the exact MIME bytes over an IMAP move and distinguishes a different envelope', async () => {
  const head = { ...headOfFetch(fetched), messageId: '' }
  const bytes = Buffer.from([
    'From: chair@example.test', 'To: ' + acct.email, 'Subject: Remote review', 'MIME-Version: 1.0',
    'Content-Type: text/calendar; charset=utf-8; method=REQUEST', '',
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:review-1',
    'DTSTAMP:20260908T090000Z', 'DTSTART:20270908T100000Z', 'SUMMARY:Planning',
    'ORGANIZER:mailto:chair@example.test', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:' + acct.email,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n'))
  const view = (source, folder, uid) => messageView({ acct, source, folder, uid, head, flags: [] })
  const expected = createHash('sha256').update(bytes).digest('hex')
  const original = await view(bytes, 'INBOX', 7)
  const archived = await view(Buffer.from(bytes), 'Archive', 34)
  assert.equal(original.messageId, '')
  assert.equal(original.invitation.uid, 'review-1')
  assert.equal(original.invitation.sourceDigest, expected)
  assert.equal(archived.invitation.sourceDigest, expected)
  const second = Buffer.concat([Buffer.from('X-Variant: independently delivered\r\n'), bytes])
  const other = await view(second, 'Archive', 34)
  assert.equal(other.invitation.uid, original.invitation.uid)
  assert.equal(other.invitation.sequence, original.invitation.sequence)
  assert.equal(other.invitation.sourceDigest, createHash('sha256').update(second).digest('hex'))
  assert.notEqual(other.invitation.sourceDigest, expected)
  const tagged = await view(Buffer.concat([Buffer.from('Message-ID: <specific@example.test>\r\n'), bytes]), 'Archive', 35)
  assert.equal(tagged.messageId, '<specific@example.test>')
  assert.equal(tagged.invitation.sourceDigest, undefined)
  assert.equal((await view(raw, 'INBOX', 8)).invitation, null)
})
