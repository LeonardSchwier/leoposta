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
