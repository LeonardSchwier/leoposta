import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listEntry, LIST_QUERY } from './messageEntry.js'

const fetched = (extra = {}) => ({
  uid: 42,
  flags: new Set(['\\Seen']),
  internalDate: new Date('2024-03-01T10:00:00Z'),
  envelope: {
    subject: 'Hello', date: new Date('2024-03-01T09:00:00Z'), messageId: '<a@example.test>',
    from: [{ name: 'Erika Muster', address: 'erika@example.test' }],
    to: [{ address: 'max@example.test' }, { address: 'anna@example.test' }],
    cc: [{ address: 'cc@example.test' }],
  },
  bodyStructure: { type: 'multipart/mixed', childNodes: [
    { type: 'text/plain', part: '1' },
    { type: 'application/pdf', part: '2', disposition: 'attachment', dispositionParameters: { filename: 'a.pdf' }, size: 1234 },
  ] },
  'in-reply-to': '<root@example.test>',
  references: '<root@example.test> <mid@example.test>',
  ...extra,
})

test('a fetched message becomes the list entry the UI reads', () => {
  const { entry, attachments } = listEntry(fetched(), 'INBOX')
  assert.equal(entry.id, '42')
  assert.equal(entry.from, 'Erika Muster')
  assert.equal(entry.fromAddress, 'erika@example.test')
  assert.deepEqual(entry.to, ['max@example.test', 'anna@example.test'])
  assert.deepEqual(entry.cc, ['cc@example.test'])
  assert.equal(entry.subject, 'Hello')
  assert.equal(entry.date, '2024-03-01T09:00:00.000Z')
  assert.deepEqual(entry.flags, ['\\Seen'])
  assert.equal(entry.hasAttachment, true)
  assert.equal(entry.attachmentCount, 1)
  assert.equal(entry.folder, 'INBOX')
  assert.equal(entry.threadId, '<root@example.test>')
  assert.equal(entry.snippet, '')
  assert.equal(attachments.length, 1)
})

test('thread id falls back to the last reference, then the uid; a missing subject is named', () => {
  assert.equal(listEntry(fetched({ 'in-reply-to': '' }), 'INBOX').entry.threadId, '<mid@example.test>')
  assert.equal(listEntry(fetched({ 'in-reply-to': '', references: '' }), 'INBOX').entry.threadId, '42')
  const bare = fetched()
  bare.envelope.subject = ''
  assert.equal(listEntry(bare, 'INBOX').entry.subject, '(No Subject)')
})

test('the list query asks for everything the entry needs', () => {
  for (const key of ['uid', 'flags', 'envelope', 'bodyStructure', 'internalDate', 'in-reply-to', 'references']) assert.ok(LIST_QUERY[key], key)
})
