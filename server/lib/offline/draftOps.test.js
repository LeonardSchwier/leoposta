import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { flushOutbox } from './outbox.js'
import { queueDraftSave, queueDraftDiscard, retireDraftSaves } from './draftOps.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-draftops-'))
const SOURCE = Buffer.from('From: erika@example.test\r\nSubject: Plan\r\n\r\nhalf-written')

function seeded() {
  const s = openStore(tmp())
  s.setFolder('INBOX', { delimiter: '/', uidvalidity: 1 })
  s.setFolder('Entwürfe', { delimiter: '/', specialUse: '\\Drafts', uidvalidity: 5 })
  s.putMessages('Entwürfe', [{ uid: 4, flags: ['\\Draft'], date: '2024-01-01T00:00:00Z', size: 1, subject: 'Old' }])
  return s
}

function server({ validity = 5, refuse = null, down = null, gone = false } = {}) {
  const calls = []
  return {
    calls,
    mailbox: { uidValidity: BigInt(validity) },
    async list() { return [{ path: 'Entwürfe', specialUse: '\\Drafts', flags: new Set() }] },
    async append(target, src, flags) {
      if (down) throw down
      if (refuse) throw refuse
      calls.push(['append', target, flags, src.toString()])
      return { destination: target, uid: 9 }
    },
    async getMailboxLock(p) { calls.push(['lock', p]); return { path: p, release() {} } },
    async fetchOne(uid) { return gone ? false : { uid: Number(uid), flags: new Set(['\\Draft']) } },
    async messageDelete(uid) { calls.push(['delete', uid]); return true },
  }
}

test('a draft saved offline waits in the outbox, in the folder the copy knows as Drafts, and the replaced draft leaves the copy', () => {
  const s = seeded()
  assert.equal(queueDraftSave(s, { source: SOURCE, replaceUid: 4 }), 'Entwürfe')
  assert.equal(s.message('Entwürfe', 4), null)
  assert.deepEqual(s.pending().map((o) => [o.kind, o.folder, o.uid, o.uidvalidity]), [['draft-save', 'Entwürfe', 0, 5]])
  s.close()
})

test('without a Drafts folder in the copy the default name is used', () => {
  const s = openStore(tmp())
  assert.equal(queueDraftSave(s, { source: SOURCE }), 'Drafts')
  s.close()
})

test('replay appends the draft once with the draft flags, removes the replaced one and is done', async () => {
  const s = seeded()
  queueDraftSave(s, { source: SOURCE, replaceUid: 4 })
  const c = server()
  assert.deepEqual(await flushOutbox({ client: c, store: s }), { done: 1, failed: 0 })
  assert.deepEqual(c.calls.filter((x) => x[0] === 'append'), [['append', 'Entwürfe', ['\\Draft', '\\Seen'], SOURCE.toString()]])
  assert.deepEqual(c.calls.filter((x) => x[0] === 'delete'), [['delete', '4']])
  assert.deepEqual(s.outboxCounts(), { pending: 0, failed: 0 })
  await flushOutbox({ client: c, store: s })
  assert.equal(c.calls.filter((x) => x[0] === 'append').length, 1)
  s.close()
})

test('the replaced draft is left alone when the folder was reset on the server', async () => {
  const s = seeded()
  queueDraftSave(s, { source: SOURCE, replaceUid: 4 })
  const c = server({ validity: 6 })
  assert.deepEqual(await flushOutbox({ client: c, store: s }), { done: 1, failed: 0 })
  assert.deepEqual(c.calls.filter((x) => x[0] === 'delete'), [])
  s.close()
})

test('a refused draft is failed with the reason; a lost connection keeps it waiting', async () => {
  const s = seeded()
  queueDraftSave(s, { source: SOURCE })
  const refuse = Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'Quota exceeded' })
  assert.deepEqual(await flushOutbox({ client: server({ refuse }), store: s }), { done: 0, failed: 1 })
  assert.match(s.failedOps()[0].error, /Quota exceeded/)
  queueDraftSave(s, { source: SOURCE })
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  await assert.rejects(flushOutbox({ client: server({ down }), store: s }), /ECONNREFUSED/)
  assert.deepEqual(s.outboxCounts(), { pending: 1, failed: 1 })
  s.close()
})

test('retry after losing the connection during cleanup cannot append a second draft', async () => {
  const store = seeded()
  queueDraftSave(store, { source: SOURCE, replaceUid: 4 })
  const client = server()
  const remove = client.messageDelete
  client.messageDelete = async () => { throw Object.assign(new Error('lost'), { code: 'ECONNRESET' }) }
  await assert.rejects(flushOutbox({ client, store }), /lost/)
  client.messageDelete = remove
  assert.deepEqual(await flushOutbox({ client, store }), { done: 1, failed: 0 })
  assert.equal(client.calls.filter(c => c[0] === 'append').length, 1)
  assert.deepEqual(client.calls.filter(c => c[0] === 'delete'), [['delete', '4']])
  store.close()
})

test('a different Drafts mailbox with the same UIDVALIDITY does not lose its draft', async () => {
  const store = seeded()
  queueDraftSave(store, { source: SOURCE, replaceUid: 4 })
  const client = server()
  client.list = async () => [{ path: 'Other', specialUse: '\\Drafts' }]
  await flushOutbox({ client, store })
  assert.equal(client.calls.some(c => c[0] === 'delete'), false)
  store.close()
})

test('a draft the server stored before the answer was lost is not appended a second time', async () => {
  const store = seeded()
  const source = Buffer.from('Message-ID: <draft-1@example.test>\r\n' + SOURCE.toString())
  queueDraftSave(store, { source, replaceUid: 4 })
  const client = server()
  const stored = []
  client.search = async (query) => { assert.deepEqual(query, { header: { 'message-id': '<draft-1@example.test>' } }); return [...stored] }
  const append = client.append
  client.append = async (...args) => { await append(...args); stored.push(9); throw Object.assign(new Error('lost'), { code: 'ECONNRESET' }) }
  await assert.rejects(flushOutbox({ client, store }), /lost/)
  assert.deepEqual(await flushOutbox({ client, store }), { done: 1, failed: 0 })
  assert.equal(client.calls.filter((c) => c[0] === 'append').length, 1)
  assert.deepEqual(client.calls.filter((c) => c[0] === 'delete'), [['delete', '4']])
  store.close()
})

test('a queued draft removes the copies of its earlier saves whose answer was lost', async () => {
  const store = seeded()
  queueDraftSave(store, { source: SOURCE, replaceSaves: ['earlier-save'] })
  const client = server()
  client.search = async () => [3, 9]
  assert.deepEqual(await flushOutbox({ client, store }), { done: 1, failed: 0 })
  assert.deepEqual(client.calls.filter((c) => c[0] === 'delete'), [['delete', '3']])
  store.close()
})

test('a save retired during the preceding operation is skipped by the running sync', async () => {
  const store = seeded()
  queueDraftSave(store, { source: SOURCE })
  queueDraftSave(store, { source: Buffer.from('Message-ID: <take-back-00000003@example.test>\r\n\r\nSuperseded') })
  const client = server()
  const append = client.append
  client.append = async (...args) => {
    retireDraftSaves(store, ['take-back-00000003'])
    return append(...args)
  }
  client.search = async () => []
  await flushOutbox({ client, store })
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'append').map(call => call[3]), [SOURCE.toString()])
  store.close()
})

test('an online replacement cleans up an earlier append that completes after its search', async () => {
  const store = seeded()
  queueDraftSave(store, { source: Buffer.from('Message-ID: <take-back-00000004@example.test>\r\n\r\nSuperseded') })
  const client = server()
  let arrived = false
  client.search = async () => arrived ? [9] : []
  client.append = async (target) => {
    retireDraftSaves(store, ['take-back-00000004'])
    arrived = true
    return { destination: target, uid: 9 }
  }
  await flushOutbox({ client, store })
  await flushOutbox({ client, store })
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'delete'), [['delete', '9']])
  assert.deepEqual(store.outboxCounts(), { pending: 0, failed: 0 })
  store.close()
})

test('discard retires its queued copy and clears a copy that arrived during a lost response', async () => {
  const store = seeded()
  const source = Buffer.from('Message-ID: <take-back-00000001@example.test>\r\n\r\nOriginal')
  queueDraftSave(store, { source })
  queueDraftSave(store, { source: SOURCE })
  queueDraftDiscard(store, 'take-back-00000001')
  const client = server()
  client.search = async query => {
    assert.equal(query.header['message-id'], '<take-back-00000001@')
    return [13]
  }
  assert.deepEqual(await flushOutbox({ client, store }), { done: 2, failed: 0 })
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'delete'), [['delete', '13']])
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'append').map(call => call[3]), [SOURCE.toString()])
  store.close()
})

test('an offline replacement retires the queued take-back without appending its original', async () => {
  const store = seeded()
  queueDraftSave(store, { source: Buffer.from('Message-ID: <take-back-00000002@example.test>\r\n\r\nOriginal') })
  queueDraftSave(store, { source: SOURCE, replaceSaves: ['take-back-00000002'] })
  const client = server()
  client.search = async () => []
  assert.deepEqual(await flushOutbox({ client, store }), { done: 1, failed: 0 })
  assert.deepEqual(client.calls.filter(([kind]) => kind === 'append').map(call => call[3]), [SOURCE.toString()])
  store.close()
})
