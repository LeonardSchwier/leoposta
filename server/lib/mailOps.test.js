import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runFlags, runMove, runDelete } from './mailOps.js'
import { MailActionError, MessageNotFoundError } from './removal.js'

function fakeClient({ has = true, move = true, trash = 'Trash', mailboxes } = {}) {
  const calls = []
  const client = {
    calls,
    capabilities: new Set(['MOVE']),
    async getMailboxLock(p) { calls.push(['lock', p]); return { path: p, release() { calls.push(['release', p]) } } },
    async fetchOne() { return has ? { uid: 1 } : false },
    async messageFlagsAdd(u, f) { calls.push(['add', u, f]); return true },
    async messageFlagsRemove(u, f) { calls.push(['remove', u, f]); return true },
    async messageMove(u, to) { calls.push(['move', u, to]); return move ? { destination: to, uidMap: new Map([[u, 77]]) } : false },
    async list() { return mailboxes || [{ path: 'INBOX', specialUse: '\\Inbox' }, { path: trash, specialUse: '\\Trash' }, { path: 'Archive', specialUse: '\\Archive' }] },
    async mailboxCreate(p) { calls.push(['create', p]); return { path: p } },
  }
  return client
}

test('flags are added and removed in the named folder and the lock is released', async () => {
  const c = fakeClient()
  await runFlags(c, { folder: 'INBOX', uid: 5, add: ['\\Seen'], remove: ['\\Flagged'] })
  assert.deepEqual(c.calls, [['lock', 'INBOX'], ['add', 5, ['\\Seen']], ['remove', 5, ['\\Flagged']], ['release', 'INBOX']])
})

test('a message that is gone is reported as gone, and the lock is still released', async () => {
  const c = fakeClient({ has: false })
  await assert.rejects(runFlags(c, { folder: 'INBOX', uid: 5, add: ['\\Seen'] }), MessageNotFoundError)
  assert.deepEqual(c.calls.at(-1), ['release', 'INBOX'])
})

test('move goes to an explicit folder or to the special-use folder; the new uid is returned', async () => {
  const c = fakeClient()
  assert.deepEqual(await runMove(c, { from: 'INBOX', uid: 5, to: 'Projects' }), { folder: 'Projects', uid: 77 })
  assert.deepEqual(await runMove(c, { from: 'INBOX', uid: 5, special: '\\Archive' }), { folder: 'Archive', uid: 77 })
  await assert.rejects(runMove(c, { from: 'INBOX', uid: 5, to: 'INBOX' }), /already in INBOX/)
  await assert.rejects(runMove(fakeClient({ move: false }), { from: 'INBOX', uid: 5, to: 'X' }), MailActionError)
})

test('delete moves to Trash, and removes for good only inside Trash', async () => {
  const c = fakeClient()
  assert.deepEqual(await runDelete(c, { folder: 'INBOX', uid: 5 }), { trashed: true, folder: 'Trash', uid: 77 })
  const inTrash = fakeClient()
  inTrash.messageDelete = async (u) => { inTrash.calls.push(['expunge', u]); return true }
  assert.deepEqual(await runDelete(inTrash, { folder: 'Trash', uid: 5 }), { trashed: false, folder: 'Trash' })
  assert.deepEqual(inTrash.calls.find((x) => x[0] === 'expunge'), ['expunge', 5])
})

test('a change made under another UIDVALIDITY is refused, because its uid may now name a different message', async () => {
  const c = fakeClient()
  c.mailbox = { uidValidity: 8n }
  await assert.rejects(runFlags(c, { folder: 'INBOX', uid: 5, add: ['\\Seen'], uidvalidity: 7 }), /reset on the server/)
  assert.equal(c.calls.some((x) => x[0] === 'add'), false)
  assert.deepEqual(c.calls.at(-1), ['release', 'INBOX'])
  c.mailbox = { uidValidity: 7n }
  await runFlags(c, { folder: 'INBOX', uid: 5, add: ['\\Seen'], uidvalidity: 7 })
  assert.equal(c.calls.some((x) => x[0] === 'add'), true)
  await assert.rejects(runDelete(Object.assign(fakeClient(), { mailbox: { uidValidity: 9n } }), { folder: 'INBOX', uid: 5, uidvalidity: 7 }), /reset on the server/)
  await assert.rejects(runMove(Object.assign(fakeClient(), { mailbox: { uidValidity: 9n } }), { from: 'INBOX', uid: 5, to: 'X', uidvalidity: 7 }), /reset on the server/)
})
