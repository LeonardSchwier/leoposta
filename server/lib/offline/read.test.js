import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { isUnreachable, copyList, copyMessage, copyHeaders, copySource, copyFolders, copySearch } from './read.js'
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
