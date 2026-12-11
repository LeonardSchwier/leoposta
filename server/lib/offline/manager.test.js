import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createManager } from './manager.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-mgr-'))
const acct = { id: 'acct-1', email: 'erika@example.test' }

function client(messages = { 1: Buffer.from('Subject: a\r\n\r\nhi') }, hooks = {}) {
  let locked = ''
  return {
    connect: async () => { if (hooks.connectError) throw new Error(hooks.connectError) },
    logout: async () => { hooks.loggedOut = (hooks.loggedOut || 0) + 1 },
    list: async () => [{ path: 'INBOX', delimiter: '/' }],
    getMailboxLock: async (p) => { locked = p; return { release() {} } },
    get mailbox() { return { uidValidity: 1n, uidNext: 2, path: locked } },
    search: async () => Object.keys(messages).map(Number),
    async *fetch(range, q) {
      for (const uid of String(range).split(',').map(Number)) {
        yield { uid, flags: new Set(), size: 10, internalDate: new Date(), envelope: { subject: 'a' }, source: q.source ? messages[uid] : undefined }
      }
    },
  }
}

test('a run copies the account into its own folder and reports status', async () => {
  const dir = tmp()
  const hooks = {}
  const m = createManager({ dataDir: dir, accounts: () => [acct], makeClient: () => client(undefined, hooks) })
  assert.deepEqual(m.status().accounts[0].state, 'waiting')
  await m.syncNow(acct.email)
  const s = m.status().accounts[0]
  assert.equal(s.state, 'idle')
  assert.equal(s.messages, 1)
  assert.equal(s.bodies, 1)
  assert.equal(s.done, true)
  assert.ok(fs.existsSync(path.join(dir, 'offline', 'acct-1', 'store.sqlite')))
  assert.equal(hooks.loggedOut, 1)
  m.stop()
})

test('a failed connection shows the reason without secrets and the next run recovers', async () => {
  const hooks = { connectError: 'getaddrinfo ENOTFOUND imap.example.test' }
  const m = createManager({ dataDir: tmp(), accounts: () => [{ ...acct, imapPass: 'hunter2' }], makeClient: () => client(undefined, hooks) })
  await m.syncNow(acct.email)
  const s = m.status().accounts[0]
  assert.equal(s.state, 'error')
  assert.match(s.error, /ENOTFOUND/)
  assert.doesNotMatch(JSON.stringify(m.status()), /hunter2/)
  delete hooks.connectError
  await m.syncNow(acct.email)
  assert.equal(m.status().accounts[0].state, 'idle')
  m.stop()
})

test('removing an account removes its local copy; other accounts keep theirs', async () => {
  const dir = tmp()
  const other = { id: 'acct-2', email: 'max@example.test' }
  const m = createManager({ dataDir: dir, accounts: () => [acct, other], makeClient: () => client() })
  await m.syncNow(acct.email)
  await m.syncNow(other.email)
  await m.removeCopy(acct)
  assert.equal(fs.existsSync(path.join(dir, 'offline', 'acct-1')), false)
  assert.ok(fs.existsSync(path.join(dir, 'offline', 'acct-2', 'store.sqlite')))
  m.stop()
})

test('an account id that tries to leave the offline folder is refused', async () => {
  const dir = tmp()
  const m = createManager({ dataDir: dir, accounts: () => [{ id: '../../x', email: 'e@example.test' }], makeClient: () => client() })
  await m.syncNow('e@example.test')
  assert.equal(m.status().accounts[0].state, 'error')
  assert.equal(fs.existsSync(path.join(dir, 'x')), false)
  m.stop()
})

test('a request during a running sync queues exactly one more run, so late mail is not missed', async () => {
  let connects = 0
  let release
  const gate = new Promise((r) => { release = r })
  const m = createManager({ dataDir: tmp(), accounts: () => [acct], makeClient: () => {
    connects++
    const c = client()
    if (connects === 1) c.connect = () => gate
    return c
  } })
  const first = m.syncNow(acct.email)
  const second = m.syncNow(acct.email)
  const third = m.syncNow(acct.email)
  release()
  await Promise.all([first, second, third])
  assert.equal(connects, 2)
  m.stop()
})

function clientWithOps(calls) {
  const base = client()
  return {
    ...base,
    mailbox: { uidValidity: 1n, uidNext: 2 },
    getMailboxLock: async (p) => { calls.push(['lock', p]); return { path: p, release() {} } },
    fetchOne: async (uid) => ({ uid: Number(uid) }),
    messageFlagsAdd: async (u, f) => { calls.push(['add', u, f]); return true },
    messageFlagsRemove: async () => true,
  }
}

test('queued changes are replayed before the copy is refreshed, and the status shows what waits and what failed', async () => {
  const dir = tmp()
  const { openStore } = await import('./store.js')
  const st = openStore(path.join(dir, 'offline', 'acct-1'))
  st.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  st.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  st.close()
  const calls = []
  const m = createManager({ dataDir: dir, accounts: () => [acct], makeClient: () => clientWithOps(calls) })
  assert.deepEqual(m.status().accounts[0].changes, { pending: 1, failed: 0, failedList: [] })
  await m.syncNow(acct.email)
  assert.deepEqual(calls.find((c) => c[0] === 'add'), ['add', 1, ['\\Seen']])
  assert.deepEqual(m.status().accounts[0].changes, { pending: 0, failed: 0, failedList: [] })
  m.stop()
})

test('a change that cannot be applied is reported with its reason in the status', async () => {
  const dir = tmp()
  const { openStore } = await import('./store.js')
  const st = openStore(path.join(dir, 'offline', 'acct-1'))
  st.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  st.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  st.close()
  const m = createManager({ dataDir: dir, accounts: () => [acct], makeClient: () => ({ ...clientWithOps([]), fetchOne: async () => false }) })
  await m.syncNow(acct.email)
  const c = m.status().accounts[0].changes
  assert.equal(c.pending, 0)
  assert.equal(c.failed, 1)
  assert.deepEqual(c.failedList.map((f) => [f.kind, f.folder, f.error]), [['flags', 'INBOX', 'The message is no longer on the server']])
  m.stop()
})
