import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { isUnreachable, copyList, copyMessage, copyHeaders, copySource, copyFolders, copySearch, copyCalendars, copyBooks, copyEvents, copyContacts } from './read.js'
import { listEntry } from '../messageEntry.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-read-'))
const acct = { email: 'max@example.test' }

function raw(uid) {
  return Buffer.from(`From: Erika Muster <erika@example.test>\r\nTo: max@example.test\r\nSubject: Mail ${uid}\r\nMessage-ID: <m${uid}@example.test>\r\nDate: Fri, 01 Mar 2024 09:00:00 +0000\r\nContent-Type: text/plain\r\n\r\nbody ${uid} zebra\r\n`)
}

function seeded(withBody = [1, 2]) {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 4, delimiter: '/' })
  s.setFolder('Work/Projects', { uidvalidity: 1, uidnext: 2, delimiter: '/' })
  for (const uid of [1, 2, 3]) {
    const { entry } = listEntry({ uid, flags: new Set(), internalDate: new Date(`2024-03-0${uid}T09:00:00Z`), envelope: { subject: `Mail ${uid}`, from: [{ name: 'Erika Muster', address: 'erika@example.test' }], to: [{ address: 'max@example.test' }] } }, 'INBOX')
    s.putMessages('INBOX', [{ uid, flags: uid === 1 ? ['\\Seen'] : [], date: `2024-03-0${uid}T09:00:00Z`, subject: `Mail ${uid}`, from: 'Erika Muster <erika@example.test>', to: 'max@example.test', entry }])
    if (withBody.includes(uid)) s.saveBody('INBOX', uid, raw(uid), `body ${uid} zebra`, `body ${uid} zebra`)
  }
  return s
}

test('connection problems are told apart from refusals and bad passwords', () => {
  for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EPIPE', 'NoConnection', 'EConnectionClosed']) {
    assert.equal(isUnreachable(Object.assign(new Error('x'), { code })), true, code)
  }
  assert.equal(isUnreachable(new Error('Connection not available')), true)
  assert.equal(isUnreachable(new Error('Unexpected close')), true)
  assert.equal(isUnreachable(new Error('Socket closed unexpectedly')), true)
  assert.equal(isUnreachable(new Error('The socket was closed unexpectedly')), true)
  assert.equal(isUnreachable(new Error('getaddrinfo ENOTFOUND imap.example.test')), true)
  assert.equal(isUnreachable(Object.assign(new Error('Invalid credentials'), { authenticationFailed: true })), false)
  assert.equal(isUnreachable(Object.assign(new Error('Command failed'), { responseStatus: 'NO' })), false)
  assert.equal(isUnreachable(new Error('boom')), false)
  assert.equal(isUnreachable(null), false)
})

test('the list answers like the server does, flagged as the offline copy', () => {
  const s = seeded()
  const r = copyList(s, { folder: 'INBOX', limit: 2, offset: 0 })
  assert.equal(r.offline, true)
  assert.deepEqual(r.messages.map((m) => m.id), ['3', '2'])
  assert.equal(r.total, 3)
  assert.equal(r.unreadCount, 2)
  assert.equal(r.ruleActions, 0)
  assert.equal(copyList(s, { folder: 'Nope', limit: 5, offset: 0 }), null)
  s.close()
})

test('a copied message is shown in full; one that was not copied says so', async () => {
  const s = seeded([1])
  const ok = await copyMessage(s, { folder: 'INBOX', uid: 1, acct })
  assert.equal(ok.offline, true)
  assert.match(ok.body, /body 1 zebra/)
  assert.equal(ok.messageId, '<m1@example.test>')
  assert.deepEqual(ok.flags, ['\\Seen'])
  const missing = await copyMessage(s, { folder: 'INBOX', uid: 3, acct })
  assert.deepEqual(missing, { status: 503, code: 'offline_not_copied', error: 'This message has not been copied to this computer yet, and the mail server cannot be reached.' })
  assert.deepEqual(await copyMessage(s, { folder: 'INBOX', uid: 99, acct }), { status: 404, error: 'message_not_found' })
  s.close()
})

test('headers, the raw source and folders come from the copy', () => {
  const s = seeded([1])
  const h = copyHeaders(s, 'INBOX', 1)
  assert.match(h.headers, /^From: Erika Muster/)
  assert.doesNotMatch(h.headers, /body 1/)
  assert.equal(copyHeaders(s, 'INBOX', 3), null)
  assert.match(copySource(s, 'INBOX', 1).toString(), /body 1 zebra/)
  assert.equal(copySource(s, 'INBOX', 3), null)
  const f = copyFolders(s)
  assert.deepEqual(f.map((x) => [x.id, x.name, x.parentId, x.exists, x.unseen]), [['INBOX', 'INBOX', null, 3, 2], ['Work/Projects', 'Projects', 'Work', 0, 0]])
  s.close()
})

test('search answers from the copy for one folder', () => {
  const s = seeded()
  const r = copySearch(s, { folder: 'INBOX', q: 'zebra', limit: 10 })
  assert.equal(r.offline, true)
  assert.deepEqual(r.messages.map((m) => m.id).sort(), ['1', '2'])
  assert.equal(r.total, 2)
  assert.deepEqual(copySearch(s, { folder: 'INBOX', q: 'quagga', limit: 10 }).messages, [])
  s.close()
})

const ICS_A = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20240301T100000Z\r\nDTEND:20240301T110000Z\r\nSUMMARY:Planning\r\nEND:VEVENT\r\nEND:VCALENDAR'
const ICS_B = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:b\r\nDTSTART:20250601T100000Z\r\nDTEND:20250601T110000Z\r\nSUMMARY:Later\r\nEND:VEVENT\r\nEND:VCALENDAR'
const VCF = (uid, name, mail) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\nEMAIL:${mail}\r\nEND:VCARD`

function davSeeded() {
  const s = openStore(tmp())
  s.setCollections('calendar', [{ href: '/dav/cal/work/', name: 'Work' }])
  s.upsertObjects('calendar', '/dav/cal/work/', [
    { verified: true, href: '/dav/cal/work/a.ics', etag: 'e1', uid: 'a', data: ICS_A },
    { verified: true, href: '/dav/cal/work/b.ics', etag: 'e2', uid: 'b', data: ICS_B },
  ])
  s.setCollections('card', [{ href: '/dav/card/main/', name: 'Contacts' }])
  s.upsertObjects('card', '/dav/card/main/', [
    { href: '/dav/card/main/p.vcf', etag: 'v1', uid: 'p', data: VCF('p', 'Max Beispiel', 'max@example.test') },
    { href: '/dav/card/main/q.vcf', etag: 'v2', uid: 'q', data: VCF('q', 'Anna Probe', 'anna@example.test') },
  ])
  return s
}

test('calendars and address books are listed like the server lists them', () => {
  const s = davSeeded()
  const cals = copyCalendars(s)
  assert.equal(cals.offline, true)
  assert.deepEqual(cals.calendars.map((c) => [c.href, c.displayname]), [['/dav/cal/work/', 'Work']])
  assert.deepEqual(copyBooks(s).addressBooks.map((b) => [b.href, b.displayname]), [['/dav/card/main/', 'Contacts']])
  assert.equal(copyCalendars(openStore(tmp())), null)
  s.close()
})

test('events of a calendar are expanded for the asked range, with the fields the app reads', () => {
  const s = davSeeded()
  const r = copyEvents(s, { calendar: '/dav/cal/work/', start: '2024-02-01', end: '2024-04-01' })
  assert.equal(r.offline, true)
  assert.deepEqual(r.events.map((e) => [e.uid, e.summary, e.href, e.etag, e.calendar]), [['a', 'Planning', '/dav/cal/work/a.ics', 'e1', '/dav/cal/work/']])
  assert.match(r.events[0].ics, /SUMMARY:Planning/)
  assert.deepEqual(copyEvents(s, { calendar: '/dav/cal/work/', start: '2025-01-01', end: '2026-01-01' }).events.map((e) => e.uid), ['b'])
  assert.equal(copyEvents(s, { calendar: '/dav/cal/nope/', start: '2024-01-01', end: '2024-12-31' }), null)
  s.close()
})

test('contacts are sorted by name, searchable, and carry the total', () => {
  const s = davSeeded()
  const all = copyContacts(s, { book: '/dav/card/main/' })
  assert.equal(all.offline, true)
  assert.deepEqual(all.contacts.map((c) => c.name), ['Anna Probe', 'Max Beispiel'])
  assert.equal(all.total, 2)
  assert.equal(all.contacts[0].bookUri, '/dav/card/main/')
  assert.deepEqual(copyContacts(s, { book: '/dav/card/main/', q: 'max@' }).contacts.map((c) => c.name), ['Max Beispiel'])
  assert.equal(copyContacts(s, { book: '/dav/card/main/', q: 'max@' }).total, 2)
  assert.equal(copyContacts(s, { book: '/dav/card/gone/' }), null)
  s.close()
})
