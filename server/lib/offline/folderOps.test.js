import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { flushOutbox } from './outbox.js'
import { queueFolderCreate, queueFolderRename, queueFolderDelete } from './folderOps.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-folderops-'))

function seeded() {
  const s = openStore(tmp())
  s.setFolder('INBOX', { delimiter: '.', uidvalidity: 1 })
  s.setFolder('Work', { delimiter: '.', uidvalidity: 2 })
  s.setFolder('Work.Old', { delimiter: '.', uidvalidity: 3 })
  s.putMessages('Work.Old', [{ uid: 7, flags: [], date: '2024-01-01T00:00:00Z', size: 1, subject: 'Hello', entry: { id: '7', folder: 'Work.Old', subject: 'Hello', date: '2024-01-01T00:00:00Z' } }])
  return s
}

function server({ boxes = [], refuse = null, down = null } = {}) {
  const calls = []
  const list = boxes.map((p) => ({ path: p, delimiter: '.' }))
  return {
    calls,
    async list() { if (down) throw down; return list },
    async mailboxCreate(p) { if (refuse) throw refuse; calls.push(['create', p]); list.push({ path: p, delimiter: '.' }); return { path: p } },
    async mailboxRename(a, b) { if (refuse) throw refuse; calls.push(['rename', a, b])
      for (const m of list) if (m.path === a || m.path.startsWith(`${a}.`)) m.path = b + m.path.slice(a.length)
      return { newPath: b } },
    async mailboxDelete(p) {
      if (refuse) throw refuse
      const i = list.findIndex((m) => m.path === p)
      if (i < 0) throw Object.assign(new Error('Command failed'), { responseStatus: 'NO' })
      calls.push(['delete', p])
      list.splice(i, 1)
    },
  }
}

test('create uses the delimiter of the copy and the copy shows the folder at once', () => {
  const s = seeded()
  assert.equal(queueFolderCreate(s, { name: ' Taxes ', parentId: 'Work' }), 'Work.Taxes')
  assert.equal(queueFolderCreate(s, { name: 'Taxes', parentId: 'Work' }), null)
  assert.equal(queueFolderCreate(s, { name: 'X', parentId: 'Nope' }), null)
  assert.ok(s.getFolder('Work.Taxes'))
  assert.deepEqual(s.pending().map((o) => [o.kind, o.folder, o.uid]), [['folder-create', 'Work.Taxes', 0]])
  s.close()
})

test('rename moves the folder, its subfolders and their messages in the copy', () => {
  const s = seeded()
  assert.equal(queueFolderRename(s, { from: 'Work', name: 'Jobs' }), 'Jobs')
  assert.deepEqual(s.folders().map((f) => f.path), ['INBOX', 'Jobs', 'Jobs.Old'])
  assert.equal(s.getFolder('Jobs.Old').uidvalidity, 3)
  assert.equal(s.message('Jobs.Old', 7).uid, 7)
  assert.equal(s.entry('Jobs.Old', 7).folder, 'Jobs.Old')
  assert.equal(queueFolderRename(s, { from: 'INBOX', name: 'X' }), null)
  assert.equal(queueFolderRename(s, { from: 'Jobs', to: 'INBOX' }), null)
  s.close()
})

test('delete removes the folder tree and the waiting message changes inside it', () => {
  const s = seeded()
  s.enqueue({ kind: 'flags', folder: 'Work.Old', uid: 7, payload: { add: ['\\Seen'], remove: [] } })
  assert.equal(queueFolderDelete(s, { path: 'Work' }), true)
  assert.deepEqual(s.folders().map((f) => f.path), ['INBOX'])
  assert.deepEqual(s.pending().map((o) => o.kind), ['folder-delete'])
  assert.equal(queueFolderDelete(s, { path: 'INBOX' }), false)
  s.close()
})

test('queued folder changes reach the server in order, each once, and are safe to replay', async () => {
  const s = seeded()
  queueFolderCreate(s, { name: 'Taxes' })
  queueFolderRename(s, { from: 'Work', name: 'Jobs' })
  queueFolderDelete(s, { path: 'Jobs' })
  const c = server({ boxes: ['INBOX', 'Work', 'Work.Old'] })
  assert.deepEqual(await flushOutbox({ client: c, store: s }), { done: 3, failed: 0 })
  assert.deepEqual(c.calls, [['create', 'Taxes'], ['rename', 'Work', 'Jobs'], ['delete', 'Jobs.Old'], ['delete', 'Jobs']])
  assert.deepEqual(s.outboxCounts(), { pending: 0, failed: 0 })
  s.close()
})

test('a replay that already happened on the server counts as done', async () => {
  const s = seeded()
  queueFolderCreate(s, { name: 'Taxes' })
  queueFolderRename(s, { from: 'Work', name: 'Jobs' })
  queueFolderDelete(s, { path: 'Jobs' })
  const c = server({ boxes: ['INBOX', 'Taxes'] })
  assert.deepEqual(await flushOutbox({ client: c, store: s }), { done: 2, failed: 1 })
  assert.deepEqual(c.calls, [])
  assert.match(s.failedOps()[0].error, /no longer exists/)
  s.close()
})

test('a refused folder change is failed with the server text and undone in the copy', async () => {
  const s = seeded()
  queueFolderCreate(s, { name: 'Taxes' })
  queueFolderRename(s, { from: 'Work', name: 'Jobs' })
  const refuse = Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'Mailbox name is not allowed' })
  const r = await flushOutbox({ client: server({ boxes: ['INBOX', 'Work', 'Work.Old'], refuse }), store: s })
  assert.deepEqual(r, { done: 0, failed: 2 })
  assert.deepEqual(s.failedOps().map((o) => o.error), ['Mailbox name is not allowed', 'Mailbox name is not allowed'])
  assert.deepEqual(s.folders().map((f) => f.path), ['INBOX', 'Work', 'Work.Old'])
  assert.equal(s.message('Work.Old', 7).uid, 7)
  s.close()
})

test('a lost connection keeps folder changes waiting', async () => {
  const s = seeded()
  queueFolderCreate(s, { name: 'Taxes' })
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  await assert.rejects(flushOutbox({ client: server({ down }), store: s }), /ECONNREFUSED/)
  assert.deepEqual(s.outboxCounts(), { pending: 1, failed: 0 })
  assert.ok(s.getFolder('Taxes'))
  s.close()
})

test('a new top-level folder goes under INBOX when the server keeps all folders there', () => {
  const s = openStore(tmp())
  s.setFolder('INBOX', { delimiter: '.', uidvalidity: 1 })
  s.setFolder('INBOX.Sent', { delimiter: '.', uidvalidity: 2 })
  assert.equal(queueFolderCreate(s, { name: 'Taxes' }), 'INBOX.Taxes')
  s.close()
  const t = openStore(tmp())
  t.setFolder('INBOX', { delimiter: '/', uidvalidity: 1 })
  t.setFolder('Sent', { delimiter: '/', uidvalidity: 2 })
  assert.equal(queueFolderCreate(t, { name: 'Taxes' }), 'Taxes')
  t.close()
})
