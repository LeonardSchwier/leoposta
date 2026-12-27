import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { flushOutbox } from './outbox.js'
import { queueSend, shouldQueueSend, sendDeps } from './sendOps.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-sendops-'))
const acct = { id: 'a1', email: 'erika@example.test' }
const DATA = {
  from: { name: 'Erika', address: 'erika@example.test' }, to: 'alice@example.test', subject: 'Plan', text: 'hello',
  attachments: [{ filename: 'n.txt', content: Buffer.from('x').toString('base64'), encoding: 'base64', contentType: 'text/plain' }],
}
const smtpError = (props) => Object.assign(new Error('smtp'), props)
const client = {}
let sent
let saved
let checked
let kept

function script(behaviour) {
  sendDeps.transporter = () => ({
    async sendMail(m) {
      sent.push(m)
      const b = behaviour.shift()
      if (b) throw b
      return { messageId: m.messageId, rejected: [] }
    },
  })
  sendDeps.saveSent = async (a, data, opts) => { saved.push([a.email, data.subject, opts.messageId]); return true }
  sendDeps.sentHolds = async (a, id) => { checked.push(id); return false }
  sendDeps.keepForReview = (a, message, { status, recheck }) => { kept.push([a.email, message.subject, message.text, status, ...(recheck ? ['recheck'] : [])]) }
}

beforeEach(() => { sent = []; saved = []; checked = []; kept = [] })

test('only a connection that was never made is queued; a refusal or a timeout after connecting is not', () => {
  assert.equal(shouldQueueSend(smtpError({ code: 'ECONNREFUSED' })), true)
  assert.equal(shouldQueueSend(smtpError({ code: 'EDNS' })), true)
  assert.equal(shouldQueueSend(smtpError({ responseCode: 451 })), true)
  assert.equal(shouldQueueSend(smtpError({ code: 'ETIMEDOUT' })), false)
  assert.equal(shouldQueueSend(smtpError({ responseCode: 550 })), false)
})

test('a queued send keeps the Message-ID and the date and goes out once with the Sent copy', async () => {
  const s = openStore(tmp())
  const id = queueSend(s, { messageData: DATA, date: new Date('2024-03-01T10:00:00Z') })
  assert.match(id, /^<.+@example\.test>$/)
  script([])
  assert.deepEqual(await flushOutbox({ client, store: s, acct }), { done: 1, failed: 0 })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].messageId, id)
  assert.equal(sent[0].date.toISOString(), '2024-03-01T10:00:00.000Z')
  assert.equal(sent[0].attachments[0].filename, 'n.txt')
  assert.deepEqual(saved, [['erika@example.test', 'Plan', id]])
  await flushOutbox({ client, store: s, acct })
  assert.equal(sent.length, 1)
  s.close()
})

test('while the mail server is still unreachable the send keeps waiting and does not stop the other changes', async () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1 })
  queueSend(s, { messageData: DATA })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  script([smtpError({ code: 'ECONNECTION', originalCode: 'ECONNREFUSED' })])
  const c = { mailbox: { uidValidity: 1n }, async getMailboxLock(p) { return { path: p, release() {} } }, async fetchOne() { return { uid: 1 } }, async messageFlagsAdd() { return true }, async messageFlagsRemove() { return true } }
  const first = await flushOutbox({ client: c, store: s, acct })
  assert.deepEqual([first, s.failedOps()], [{ done: 1, failed: 0 }, []])
  assert.deepEqual(s.pending().map((o) => [o.kind, o.attempts]), [['send', 1]])
  assert.equal(saved.length, 0)
  script([])
  assert.deepEqual(await flushOutbox({ client: c, store: s, acct }), { done: 1, failed: 0 })
  s.close()
})

test('a refused send is failed with the reason; one that may have reached the server is not sent again', async () => {
  const s = openStore(tmp())
  queueSend(s, { messageData: DATA })
  queueSend(s, { messageData: DATA })
  script([smtpError({ responseCode: 550, message: 'Mailbox unavailable' }), smtpError({ code: 'ETIMEDOUT', message: 'timed out' })])
  assert.deepEqual(await flushOutbox({ client, store: s, acct }), { done: 0, failed: 2 })
  const errors = s.failedOps().map((o) => o.error)
  assert.match(errors[0], /Mailbox unavailable/)
  assert.match(errors[1], /may already have received/)
  assert.deepEqual(kept, [['erika@example.test', 'Plan', 'hello', 'failed'], ['erika@example.test', 'Plan', 'hello', 'unknown']], 'the text stays available after the list of changes is dismissed')
  assert.equal(saved.length, 0)
  s.close()
})

test('a socket hang up during SMTP is terminal even if the text looks like an IMAP disconnect', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: DATA })
  script([smtpError({ code: 'ECONNRESET', message: 'socket hang up' })])
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 1 })
  assert.match(store.failedOps()[0].error, /may already have received/)
  await flushOutbox({ client, store, acct })
  assert.equal(sent.length, 1)
  store.close()
})

test('partial SMTP delivery reports refused addresses and keeps the Sent copy without retry', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: { ...DATA, cc: 'refused-copy@example.test' } })
  script([])
  sendDeps.transporter = () => ({ async sendMail(m) {
    sent.push(m)
    return { rejected: [{ address: 'refused-copy@example.test' }] }
  } })
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 1 })
  assert.match(store.failedOps()[0].error, /refused-copy@example.test/)
  assert.equal(saved.length, 1)
  await flushOutbox({ client, store, acct })
  assert.equal(sent.length, 1)
  store.close()
})

test('an accepted send with no Sent copy is reported without SMTP retry', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: DATA })
  script([])
  sendDeps.saveSent = async () => false
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 1 })
  assert.match(store.failedOps()[0].error, /Sent folder/)
  await flushOutbox({ client, store, acct })
  assert.equal(sent.length, 1)
  store.close()
})

function interrupted() {
  const store = openStore(tmp())
  const id = queueSend(store, { messageData: DATA })
  const [op] = store.pending()
  store.setPayload(op.id, { ...op.payload, started: true })
  return { store, id }
}

test('a send that was interrupted is never sent again: found in Sent it is done, otherwise the user decides', async () => {
  for (const [found, result, reviewed] of [[true, { done: 1, failed: 0 }, 0], [false, { done: 0, failed: 1 }, 1]]) {
    const { store, id } = interrupted()
    script([])
    kept = []
    sendDeps.sentHolds = async (a, asked) => { assert.equal(asked, id); return found }
    assert.deepEqual(await flushOutbox({ client, store, acct }), result)
    assert.equal(sent.length, 0)
    assert.equal(kept.length, reviewed)
    assert.deepEqual(kept.map((k) => k[3]), reviewed ? ['unknown'] : [])
    store.close()
  }
})

test('while the Sent folder cannot be read an interrupted send waits', async () => {
  const { store } = interrupted()
  script([])
  sendDeps.sentHolds = async () => { throw new Error('socket closed') }
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 0 })
  assert.deepEqual([store.outboxCounts(), sent.length], [{ pending: 1, failed: 0 }, 0])
  store.close()
})

test('the start is written down before SMTP and taken back when nothing was sent', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: DATA })
  script([])
  const seen = []
  sendDeps.transporter = () => ({ async sendMail() { seen.push(store.pending()[0].payload.started); throw smtpError({ code: 'ECONNREFUSED' }) } })
  await flushOutbox({ client, store, acct })
  assert.deepEqual([seen, store.pending()[0].payload.started], [[true], undefined])
  store.close()
})

test('when the server refuses to search Sent, the user decides instead of waiting for ever', async () => {
  const { store } = interrupted()
  queueSend(store, { messageData: DATA })
  script([smtpError({ code: 'ETIMEDOUT', message: 'timed out' })])
  sendDeps.sentHolds = async () => { throw new Error('The server refused to search Sent') }
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 2 })
  assert.deepEqual(kept.map((k) => k.slice(3)), [['unknown', 'recheck'], ['unknown', 'recheck']])
  for (const { error } of store.failedOps()) assert.match(error, /may already have received/)
  assert.equal(sent.length, 1)
  store.close()
})

test('a mail that cannot be put into Scheduled mail keeps its verdict and its text until it can', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: DATA })
  queueSend(store, { messageData: DATA })
  script([smtpError({ responseCode: 550, message: 'Mailbox unavailable' }), smtpError({ code: 'ETIMEDOUT', message: 'timed out' })])
  const keep = sendDeps.keepForReview
  sendDeps.keepForReview = () => { throw new Error('ENOSPC') }
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 0 })
  assert.equal(store.dismissFailed(), 0)
  const errors = store.pending().map((o) => o.error)
  assert.match(errors[0], /Mailbox unavailable/)
  assert.match(errors[1], /may already have received/)
  sendDeps.keepForReview = keep
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 2 })
  assert.deepEqual(kept.map((k) => k.slice(2)), [['hello', 'failed'], ['hello', 'unknown']])
  assert.match(store.failedOps()[0].error, /Mailbox unavailable/)
  assert.equal(sent.length, 2)
  store.close()
})

test('a send queued by an older version may have been interrupted, so it is not sent without asking', async () => {
  const store = openStore(tmp())
  queueSend(store, { messageData: DATA })
  const [op] = store.pending()
  const { message, date } = op.payload
  store.setPayload(op.id, { message, date })
  script([])
  assert.deepEqual(await flushOutbox({ client, store, acct }), { done: 0, failed: 1 })
  assert.deepEqual([sent.length, kept[0][3]], [0, 'unknown'])
  store.close()
})
