import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createManager } from './manager.js'
import { openStore } from './store.js'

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
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client(undefined, hooks) })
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
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [{ ...acct, imapPass: 'hunter2' }], makeClient: () => client(undefined, hooks) })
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
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct, other], makeClient: () => client() })
  await m.syncNow(acct.email)
  await m.syncNow(other.email)
  await m.removeCopy(acct)
  assert.equal(fs.existsSync(path.join(dir, 'offline', 'acct-1')), false)
  assert.ok(fs.existsSync(path.join(dir, 'offline', 'acct-2', 'store.sqlite')))
  m.stop()
})

test('an account id that tries to leave the offline folder is refused', async () => {
  const dir = tmp()
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [{ id: '../../x', email: 'e@example.test' }], makeClient: () => client() })
  await m.syncNow('e@example.test')
  assert.equal(m.status().accounts[0].state, 'error')
  assert.equal(fs.existsSync(path.join(dir, 'x')), false)
  m.stop()
})

test('a request during a running sync queues exactly one more run, so late mail is not missed', async () => {
  let connects = 0
  let release
  const gate = new Promise((r) => { release = r })
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => {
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
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => clientWithOps(calls) })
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
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => ({ ...clientWithOps([]), fetchOne: async () => false }) })
  await m.syncNow(acct.email)
  const c = m.status().accounts[0].changes
  assert.equal(c.pending, 0)
  assert.equal(c.failed, 1)
  assert.deepEqual(c.failedList.map((f) => [f.kind, f.folder, f.error]), [['flags', 'INBOX', 'The message is no longer on the server']])
  m.stop()
})

const davAcct = { ...acct, davUrl: 'http://dav.example.test/dav/' }
const emptyMultistatus = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>'

test('calendars and contacts are copied after the mail, and a DAV problem does not turn the mail copy into an error', async () => {
  const dir = tmp()
  const requests = []
  const dav = { resolveBase: async (_a, kind) => ({ basePath: kind === 'calendar' ? '/dav/cal/' : '/dav/card/' }), request: async (method, p) => { requests.push([method, p]); return { body: emptyMultistatus } } }
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [davAcct], makeClient: () => client(), dav })
  await m.syncNow(davAcct.email)
  const s = m.status().accounts[0]
  assert.equal(s.state, 'idle')
  assert.equal(s.dav.state, 'idle')
  assert.deepEqual([s.dav.calendars, s.dav.events, s.dav.books, s.dav.contacts], [0, 0, 0, 0])
  assert.deepEqual(requests.map((r) => r[1]), ['/dav/cal/', '/dav/card/'])

  const down = { ...dav, request: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) } }
  const m2 = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [davAcct], makeClient: () => client(), dav: down })
  await m2.syncNow(davAcct.email)
  const s2 = m2.status().accounts[0]
  assert.equal(s2.state, 'idle')
  assert.equal(s2.dav.state, 'error')
  assert.match(s2.dav.error, /ECONNREFUSED/)
  m.stop()
  m2.stop()
})

test('an account without a CalDAV/CardDAV address has no DAV copy', async () => {
  const requests = []
  const dav = { resolveBase: async () => ({ basePath: '/' }), request: async (...a) => { requests.push(a); return { body: emptyMultistatus } } }
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client(), dav })
  await m.syncNow(acct.email)
  assert.equal(m.status().accounts[0].dav.state, 'off')
  assert.equal(requests.length, 0)
  m.stop()
})

test('the calendar and contact copy runs even when the mail server cannot be reached', async () => {
  const dav = { resolveBase: async (_a, kind) => ({ basePath: kind === 'calendar' ? '/dav/cal/' : '/dav/card/' }), request: async () => ({ body: emptyMultistatus }) }
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [davAcct], makeClient: () => client(undefined, { connectError: 'connect ECONNREFUSED' }), dav })
  await m.syncNow(davAcct.email)
  const s = m.status().accounts[0]
  assert.equal(s.state, 'error')
  assert.equal(s.dav.state, 'idle')
  m.stop()
})

test('queued calendar and contact changes are replayed before the DAV copy is refreshed', async () => {
  const dir = tmp()
  const { openStore } = await import('./store.js')
  const st = openStore(path.join(dir, 'offline', 'acct-1'))
  st.enqueue({ kind: 'dav-put', folder: '/dav/cal/work/', uid: 0, payload: { type: 'calendar', href: '/dav/cal/work/n.ics', uid: 'n', data: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', etag: '' } })
  st.close()
  const calls = []
  const dav = {
    resolveBase: async (_a, kind) => ({ basePath: kind === 'calendar' ? '/dav/cal/' : '/dav/card/' }),
    request: async (method, p, _b, _c, _a, _d, headers) => { calls.push([method, p, headers && headers['If-None-Match']]); return { body: emptyMultistatus, headers: { etag: '"x"' } } },
  }
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [davAcct], makeClient: () => client(), dav })
  await m.syncNow(davAcct.email)
  assert.deepEqual(calls[0], ['PUT', '/dav/cal/work/n.ics', '*'])
  assert.deepEqual(m.status().accounts[0].changes, { pending: 0, failed: 0, failedList: [] })
  m.stop()
})

test('listeners hear about progress and the end of a run, and stop hearing after they unsubscribe', async () => {
  const { pause } = await import('../timers.js')
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client() })
  const seen = []
  const off = m.subscribe((status) => seen.push(status.accounts[0].state))
  await m.syncNow(acct.email)
  assert.equal(seen[0], 'syncing')
  assert.equal(seen.at(-1), 'idle')
  off()
  const count = seen.length
  await m.syncNow(acct.email)
  await pause(400)
  assert.equal(seen.length, count)
  m.stop()
})

test('a change queued through withCopy is announced to listeners, a plain read is not', async () => {
  const { pause } = await import('../timers.js')
  const dir = tmp()
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client() })
  await m.syncNow(acct.email)
  const seen = []
  m.subscribe((s) => seen.push(s.accounts[0].changes.pending))
  await m.withCopy(acct, (store) => store.counts())
  await pause(450)
  assert.deepEqual(seen, [])
  await m.withCopy(acct, (store) => { store.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 }); store.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } }) })
  await pause(450)
  assert.deepEqual(seen, [1])
  m.stop()
})

test('the status says when the copy is paused for lack of disk space', async () => {
  const m = createManager({ dataDir: tmp(), accounts: () => [acct], makeClient: () => client(), hasRoom: () => false })
  await m.syncNow(acct.email)
  const s = m.status().accounts[0]
  assert.equal(s.paused, 'low-disk')
  assert.equal(s.done, false)
  assert.equal(s.messages, 1)
  assert.equal(s.bodies, 0)
  m.stop()
})

test('Account Health sees a pause accepted during logout before and after the sync finishes', async () => {
  const dataDir = tmp()
  const wait = Promise.withResolvers()
  const logout = Promise.withResolvers()
  const makeClient = () => ({ ...client(), logout: () => { logout.resolve(); return wait.promise } })
  const create = () => createManager({ dataDir, accounts: () => [acct], hasRoom: () => true, makeClient })
  const m = create()
  const updates = []
  const stop = m.subscribe(({ accounts }) => updates.push(accounts[0].paused))
  const copy = m.syncNow(acct.email)
  try {
    await logout.promise
    assert.equal(await m.setPaused(acct.email, true), true)
    assert.equal(m.status().accounts[0].paused, 'user')
    assert.equal(updates.at(-1), 'user')
    wait.resolve()
    await copy
    assert.equal(m.status().accounts[0].paused, 'user')
    assert.equal(updates.at(-1), 'user')
    const afterRestart = create()
    try {
      assert.equal(afterRestart.status().accounts[0].paused, 'user')
    } finally {
      afterRestart.stop()
    }
  } finally {
    wait.resolve()
    await copy
    stop()
    m.stop()
  }
})

test('Account Health shows the last user choice during a connection error', async () => {
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  const makeClient = () => ({ ...client(), connect: () => { started.resolve(); return waiting.promise } })
  const m = createManager({ dataDir: tmp(), accounts: () => [acct], makeClient })
  const copy = m.syncNow(acct.email)
  try {
    await started.promise
    for (const paused of [true, false, true]) {
      await m.setPaused(acct.email, paused)
      assert.equal(m.status().accounts[0].paused, paused ? 'user' : '')
    }
    waiting.reject(new Error('offline'))
    await copy
    const saved = m.status().accounts[0]
    assert.equal(saved.paused, 'user')
    assert.equal(saved.state, 'error')
  } finally {
    waiting.resolve()
    await copy
    m.stop()
  }
})

test('a user pause takes precedence over a disk warning and resume reveals the warning', async () => {
  const m = createManager({ dataDir: tmp(), accounts: () => [acct], makeClient: () => client(), hasRoom: () => false })
  try {
    await m.syncNow(acct.email)
    assert.equal(m.status().accounts[0].paused, 'low-disk')
    await m.setPaused(acct.email, true)
    assert.equal(m.status().accounts[0].paused, 'user')
    await m.setPaused(acct.email, false)
    assert.equal(m.status().accounts[0].paused, 'low-disk')
  } finally {
    m.stop()
  }
})

for (const mode of ['pause', 'scope']) {
  for (const action of ['set', 'reset', 'remove']) {
    test(`rejected ${mode} ${action} keeps the saved offline preference active`, async () => {
      const dataDir = tmp()
      const create = () => createManager({ dataDir, accounts: () => [acct], hasRoom: () => true, makeClient: () => client() })
      const m = create()
      const file = path.join(dataDir, 'offline', mode === 'pause' ? 'paused.json' : 'scope.json')
      const store = (limited) => mode === 'pause' ? m.setPaused(acct.email, limited)
        : m.setScope(acct.email, { scope: limited ? '3m' : 'all', skip: [] })
      const limited = action !== 'set'
      const verify = (manager) => {
        const status = manager.status().accounts[0]
        if (mode === 'pause') {
          assert.equal(manager.isPaused(acct), limited)
          assert.equal(status.paused, limited ? 'user' : '')
        } else {
          assert.equal(status.scope.scope, limited ? '3m' : 'all')
        }
      }
      try {
        await store(limited)
        const directory = path.join(dataDir, 'offline', acct.id)
        if (action === 'remove') {
          fs.mkdirSync(directory)
          await m.setPaused(acct.email, true)
          await m.setScope(acct.email, { scope: '3m', skip: [] })
        }
        if (limited) fs.renameSync(file, file + '.old')
        fs.mkdirSync(file, { recursive: true })
        try {
          await assert.rejects(action === 'remove' ? m.removeCopy(acct) : store(!limited), { code: /EISDIR|ERR_FS_EISDIR|EPERM|EACCES/ })
        } finally {
          fs.rmdirSync(file)
          if (limited) fs.renameSync(file + '.old', file)
        }
        if (action === 'remove') {
          assert.equal(fs.existsSync(directory), false)
          if (mode === 'pause') assert.equal(m.scopeOf(acct).scope, 'all')
          else assert.equal(m.isPaused(acct), false)
        }
        verify(m)
        const fresh = create()
        try {
          verify(fresh)
        } finally {
          fresh.stop()
        }
      } finally {
        m.stop()
      }
    })
  }
}

for (const mode of ['pause', 'scope']) {
  test(`unreadable ${mode} delays copying and is retried before another account can overwrite it`, async () => {
    const dataDir = tmp()
    const other = { email: 'alex@example.test', id: 'acct-2' }
    let connections = 0
    const makeClient = () => { connections++; return client() }
    const create = () => createManager({ dataDir, accounts: () => [acct, other], makeClient, hasRoom: () => true })
    const update = (m, account) => mode === 'pause' ? m.setPaused(account.email, true)
      : m.setScope(account.email, { scope: '3m', skip: ['Archive'] })
    const first = create()
    await update(first, acct)
    first.stop()
    const file = path.join(dataDir, 'offline', mode === 'pause' ? 'paused.json' : 'scope.json')
    const m = create()
    fs.renameSync(file, file + '.old')
    fs.mkdirSync(file)
    try {
      const current = m.status().accounts[0]
      assert.equal(current.state, 'error')
      assert.equal(current.error, 'Offline preferences could not be read.')
      await m.syncNow(acct.email)
      assert.equal(connections, 0)
      await assert.rejects(update(m, other))
    } finally {
      fs.rmdirSync(file)
      fs.renameSync(file + '.old', file)
    }
    await update(m, other)
    const fresh = create()
    try {
      for (const manager of [m, fresh]) {
        for (const saved of manager.status().accounts) {
          if (mode === 'pause') assert.equal(saved.paused, 'user')
          else assert.deepEqual(saved.scope, { scope: '3m', skip: ['Archive'] })
        }
      }
      await m.syncNow(acct.email)
      assert.equal(m.status().accounts[0].state, 'idle')
      assert.equal(connections, mode === 'pause' ? 0 : 1)
    } finally {
      fresh.stop()
      m.stop()
    }
  })
}

test('a paused account downloads nothing, still sends waiting changes, and keeps the choice across a restart', async () => {
  const dir = tmp()
  const messages = { 1: Buffer.from('Subject: a\r\n\r\nhi') }
  const hooks = {}
  const make = () => createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client(messages, hooks) })
  const m = make()
  await m.syncNow(acct.email)
  assert.equal(m.status().accounts[0].messages, 1)

  assert.equal(await m.setPaused(acct.email, true), true)
  assert.equal(m.status().accounts[0].paused, 'user')
  messages[2] = Buffer.from('Subject: b\r\n\r\nlater')
  await m.syncNow(acct.email)
  assert.equal(m.status().accounts[0].messages, 1)
  assert.equal(m.status().accounts[0].paused, 'user')
  assert.equal(m.status().accounts[0].state, 'idle')

  const s = openStore(path.join(dir, 'offline', 'acct-1'))
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  s.close()
  const flagged = []
  const c = client(messages, hooks)
  c.messageFlagsAdd = async (u, f) => { flagged.push([u, f]); return true }
  c.fetchOne = async (uid) => ({ uid: Number(uid) })
  const m2 = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => c })
  assert.equal(m2.isPaused(acct), true)
  await m2.syncNow(acct.email)
  assert.deepEqual(flagged, [[1, ['\\Seen']]])
  assert.equal(m2.status().accounts[0].changes.pending, 0)
  const peek = openStore(path.join(dir, 'offline', 'acct-1'))
  assert.equal(peek.outboxCounts().pending, 0)
  peek.close()

  await m2.setPaused(acct.email, false)
  await m2.syncNow(acct.email)
  assert.equal(m2.status().accounts[0].messages, 2)
  assert.equal(m2.status().accounts[0].paused, '')
  assert.equal(fs.existsSync(path.join(dir, 'offline', 'paused.json')), false)
  m.stop()
  m2.stop()
})

test('pausing an unknown account is refused, a pause before the first copy creates no store, and removing the copy forgets the pause', async () => {
  const dir = tmp()
  const hooks = {}
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client(undefined, hooks) })
  assert.equal(await m.setPaused('nobody@example.test', true), false)
  await m.setPaused(acct.email, true)
  assert.equal(fs.statSync(path.join(dir, 'offline', 'paused.json')).mode & 0o777, 0o600)
  await m.syncNow(acct.email)
  assert.equal(hooks.loggedOut, undefined)
  assert.equal(fs.existsSync(path.join(dir, 'offline', 'acct-1')), false)
  await m.removeCopy(acct)
  assert.equal(fs.existsSync(path.join(dir, 'offline', 'paused.json')), false)
  m.stop()
})

test('a damaged pause file is moved aside and nothing is paused', async () => {
  const dir = tmp()
  fs.mkdirSync(path.join(dir, 'offline'))
  fs.writeFileSync(path.join(dir, 'offline', 'paused.json'), '{not json')
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client() })
  const log = console.error
  console.error = () => {}
  try { assert.equal(m.isPaused(acct), false) } finally { console.error = log }
  m.stop()
})

test('status reports the usage, the estimate and the per-message limit after a run', async () => {
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client(), maxBytes: 5 })
  assert.equal(m.status().accounts[0].usage.total, 0)
  await m.syncNow(acct.email)
  const s = m.status().accounts[0]
  assert.equal(s.messageLimit, 5)
  assert.equal(s.usage.estimate, 10)
  assert.equal(s.usage.tooLarge, 1)
  assert.equal(s.usage.mail, 0)
  assert.ok(s.usage.index > 0)
  assert.deepEqual(s.usage.folders, [{ path: 'INBOX', messages: 1, bodies: 0, bytes: 0, tooLarge: 1 }])
})

test('status and short reads do not re-check the whole database', async (t) => {
  const m = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client() })
  await m.syncNow(acct.email)
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare')
  m.status()
  assert.equal(await m.withCopy(acct, (store) => store.uids('INBOX').length), 1)
  assert.equal(prepare.mock.calls.filter((c) => String(c.arguments[0]).includes('quick_check')).length, 0)
  m.stop()
})

test('a damaged database does not break a status update or a short read: it is rebuilt', async () => {
  for (const use of [(m) => m.status(), (m) => m.withCopy(acct, (store) => store.uids('INBOX'))]) {
    const dir = tmp()
    const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client() })
    await m.syncNow(acct.email)
    const file = path.join(dir, 'offline', 'acct-1', 'store.sqlite')
    const bytes = fs.readFileSync(file)
    fs.writeFileSync(file, Buffer.concat([bytes.subarray(0, 4096), Buffer.alloc(8192, 0xff), bytes.subarray(12288)]))
    await use(m)
    assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.includes('.corrupt-')))
    m.stop()
  }
})

test('a sync run checks and repairs the copy once a day, not on every run', async (t) => {
  let at = 1_000_000
  const dir = tmp()
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], now: () => at, makeClient: () => client() })
  const prepare = t.mock.method(DatabaseSync.prototype, 'prepare')
  const checks = () => prepare.mock.calls.filter((c) => String(c.arguments[0]).includes('quick_check')).length
  const orphan = path.join(dir, 'offline', 'acct-1', 'mail', 'left', '9.eml')
  const leave = () => { fs.mkdirSync(path.dirname(orphan), { recursive: true }); fs.writeFileSync(orphan, 'x') }
  await m.syncNow(acct.email)
  assert.equal(checks(), 1)
  leave()
  at += 5 * 60 * 1000
  await m.syncNow(acct.email)
  assert.equal(checks(), 1)
  assert.equal(fs.existsSync(orphan), true)
  at += 24 * 60 * 60 * 1000
  await m.syncNow(acct.email)
  assert.equal(checks(), 2)
  assert.equal(fs.existsSync(orphan), false)
  at -= 60 * 60 * 1000
  await m.syncNow(acct.email)
  assert.equal(checks(), 3)
  m.stop()
})

test('while the check runs, the database is neither opened for changes nor for reading', async () => {
  const dir = tmp()
  let release
  let held = false
  const m = createManager({ hasRoom: () => true, dataDir: dir, accounts: () => [acct], makeClient: () => client(), check: () => (held ? new Promise((r) => { release = r }) : undefined), now: () => (held ? 1e12 : 0) })
  await m.syncNow(acct.email)
  held = true
  const run = m.syncNow(acct.email)
  let used = false
  const change = m.withCopy(acct, () => { used = true; return 1 })
  await new Promise((r) => setImmediate(r))
  assert.equal(used, false)
  release()
  await Promise.all([run, change])
  assert.equal(used, true)
  m.stop()
})

test('paused replay passes the sending account to SMTP and the Sent folder', async () => {
  const { queueSend, sendDeps } = await import('./sendOps.js')
  const original = { ...sendDeps }
  const seen = []
  const manager = createManager({ hasRoom: () => true, dataDir: tmp(), accounts: () => [acct], makeClient: () => client() })
  try {
    sendDeps.transporter = account => {
      seen.push(account)
      return { sendMail: async () => ({}) }
    }
    sendDeps.saveSent = async account => { seen.push(account); return true }
    await manager.syncNow(acct.email)
    await manager.setPaused(acct.email, true)
    await manager.withCopy(acct, store => queueSend(store, { messageData: { to: 'one@example.test', from: { address: acct.email } } }))
    await manager.syncNow(acct.email)
    assert.deepEqual(seen, [acct, acct])
  } finally {
    Object.assign(sendDeps, original)
    manager.stop()
  }
})
