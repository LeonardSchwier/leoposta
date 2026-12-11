import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { flushOutbox } from './outbox.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-outbox-'))

function server({ gone = [], down = null } = {}) {
  const calls = []
  return {
    calls,
    mailbox: { uidValidity: 1n },
    capabilities: new Set(['MOVE']),
    async getMailboxLock(p) { if (down) throw down; calls.push(['lock', p]); return { path: p, release() {} } },
    async fetchOne(uid) { return gone.includes(Number(uid)) ? false : { uid: Number(uid) } },
    async messageFlagsAdd(u, f) { calls.push(['add', u, f]); return true },
    async messageFlagsRemove(u, f) { calls.push(['remove', u, f]); return true },
    async messageMove(u, to) { calls.push(['move', u, to]); return { uidMap: new Map([[u, 900 + u]]) } },
    async list() { return [{ path: 'INBOX', specialUse: '\\Inbox' }, { path: 'Trash', specialUse: '\\Trash' }, { path: 'Archive', specialUse: '\\Archive' }] },
  }
}

function seeded() {
  const s = openStore(tmp())
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 9 })
  return s
}

test('queued changes reach the server in the order they were made, each once', async () => {
  const s = seeded()
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.enqueue({ kind: 'move', folder: 'INBOX', uid: 2, payload: { special: '\\Archive' } })
  s.enqueue({ kind: 'delete', folder: 'INBOX', uid: 3, payload: {} })
  const c = server()
  const r = await flushOutbox({ client: c, store: s })
  assert.deepEqual(r, { done: 3, failed: 0 })
  assert.deepEqual(c.calls.filter((x) => ['add', 'move'].includes(x[0])), [['add', 1, ['\\Seen']], ['move', 2, 'Archive'], ['move', 3, 'Trash']])
  assert.deepEqual(s.outboxCounts(), { pending: 0, failed: 0 })
  await flushOutbox({ client: c, store: s })
  assert.equal(c.calls.filter((x) => x[0] === 'move').length, 2)
  s.close()
})

test('a change the server refuses is kept as failed with the reason and does not block the ones behind it', async () => {
  const s = seeded()
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 2, payload: { add: ['\\Flagged'], remove: [] } })
  const r = await flushOutbox({ client: server({ gone: [1] }), store: s })
  assert.deepEqual(r, { done: 1, failed: 1 })
  assert.deepEqual(s.failedOps().map((o) => [o.uid, o.error]), [[1, 'The message is no longer on the server']])
  s.close()
})

test('a move or delete of a message that is already gone counts as done', async () => {
  const s = seeded()
  s.enqueue({ kind: 'move', folder: 'INBOX', uid: 1, payload: { to: 'Archive' } })
  s.enqueue({ kind: 'delete', folder: 'INBOX', uid: 2, payload: {} })
  const r = await flushOutbox({ client: server({ gone: [1, 2] }), store: s })
  assert.deepEqual(r, { done: 2, failed: 0 })
  assert.deepEqual(s.outboxCounts(), { pending: 0, failed: 0 })
  s.close()
})

test('a lost connection stops the flush, keeps everything pending and counts the attempt', async () => {
  const s = seeded()
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 2, payload: { add: ['\\Seen'], remove: [] } })
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  await assert.rejects(flushOutbox({ client: server({ down }), store: s }), /ECONNREFUSED/)
  assert.deepEqual(s.pending().map((o) => [o.uid, o.attempts]), [[1, 1], [2, 0]])
  assert.deepEqual(s.outboxCounts(), { pending: 2, failed: 0 })
  s.close()
})

test('a change made under another UIDVALIDITY is not applied and says why', async () => {
  const s = seeded()
  s.enqueue({ kind: 'delete', folder: 'INBOX', uid: 1, payload: {} })
  const c = server()
  c.mailbox = { uidValidity: 5n }
  const r = await flushOutbox({ client: c, store: s })
  assert.deepEqual(r, { done: 0, failed: 1 })
  assert.match(s.failedOps()[0].error, /reset on the server/)
  assert.equal(c.calls.some((x) => x[0] === 'move'), false)
  s.close()
})

test('a stop request ends the flush between changes', async () => {
  const s = seeded()
  for (const uid of [1, 2, 3]) s.enqueue({ kind: 'flags', folder: 'INBOX', uid, payload: { add: ['\\Seen'], remove: [] } })
  let n = 0
  const r = await flushOutbox({ client: server(), store: s, shouldStop: () => ++n > 1 })
  assert.equal(r.done, 1)
  assert.equal(s.pending().length, 2)
  s.close()
})

test('calendar and contact changes in the same outbox are not touched by the mail replay', async () => {
  const s = seeded()
  s.enqueue({ kind: 'dav-put', folder: '/dav/cal/work/', uid: 0, payload: { type: 'calendar', href: '/dav/cal/work/a.ics', uid: 'a', data: 'x', etag: '' } })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  const r = await flushOutbox({ client: server(), store: s })
  assert.deepEqual(r, { done: 1, failed: 0 })
  assert.deepEqual(s.pending().map((o) => o.kind), ['dav-put'])
  s.close()
})
