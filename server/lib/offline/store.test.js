import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-store-'))
const row = (uid, extra = {}) => ({ uid, flags: [], date: `2024-01-${String(uid).padStart(2, '0')}T10:00:00Z`, size: 100, subject: `s${uid}`, from: 'a@example.test', to: 'b@example.test', ...extra })

test('folders and message rows survive a reopen; files and the database are private', () => {
  const dir = tmp()
  let s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 7, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.close()
  s = openStore(dir)
  assert.equal(s.getFolder('INBOX').uidvalidity, 7)
  assert.deepEqual(s.uids('INBOX'), [1, 2])
  assert.equal(fs.statSync(path.join(dir, 'store.sqlite')).mode & 0o077, 0)
  s.close()
})

test('bodies are written beside the rows, newest first, and found by search', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 4 })
  s.putMessages('INBOX', [row(1), row(2), row(3)])
  assert.deepEqual(s.missingBodies('INBOX', 2), [3, 2])
  s.saveBody('INBOX', 3, Buffer.from('Subject: x\r\n\r\nhello'), 'zebra crossing')
  assert.deepEqual(s.missingBodies('INBOX', 5), [2, 1])
  const file = s.bodyPath('INBOX', 3)
  assert.equal(fs.readFileSync(file, 'utf8'), 'Subject: x\r\n\r\nhello')
  assert.equal(fs.statSync(file).mode & 0o077, 0)
  assert.deepEqual(s.search('zebra').map((m) => m.uid), [3])
  assert.deepEqual(s.search('quagga'), [])
  s.close()
})

test('a path-like folder name never leaves the store directory', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('../../evil', { uidvalidity: 1, uidnext: 2 })
  s.putMessages('../../evil', [row(1)])
  s.saveBody('../../evil', 1, Buffer.from('x'), 'x')
  assert.ok(s.bodyPath('../../evil', 1).startsWith(path.join(dir, 'mail') + path.sep))
  s.close()
})

test('removing uids and resetting a folder delete rows, files and search text', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.saveBody('INBOX', 1, Buffer.from('a'), 'alpha')
  const f = s.bodyPath('INBOX', 1)
  s.removeUids('INBOX', [1])
  assert.equal(fs.existsSync(f), false)
  assert.deepEqual(s.search('alpha'), [])
  s.resetFolder('INBOX', 2)
  assert.deepEqual(s.uids('INBOX'), [])
  assert.equal(s.getFolder('INBOX').uidvalidity, 2)
  s.close()
})

test('repair re-queues rows whose file is gone and removes files without a row', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1), row(2)])
  s.saveBody('INBOX', 1, Buffer.from('a'), 'a')
  fs.rmSync(s.bodyPath('INBOX', 1))
  fs.mkdirSync(path.dirname(s.bodyPath('INBOX', 9)), { recursive: true })
  fs.writeFileSync(s.bodyPath('INBOX', 9), 'orphan')
  const r = s.repair()
  assert.deepEqual(r, { requeued: 1, orphans: 1 })
  assert.deepEqual(s.missingBodies('INBOX', 5), [2, 1])
  assert.equal(fs.existsSync(s.bodyPath('INBOX', 9)), false)
  s.close()
})

test('counts report copied and total per account', () => {
  const dir = tmp()
  const s = openStore(dir)
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 3 })
  s.putMessages('INBOX', [row(1, { size: 10 }), row(2, { size: 20 })])
  s.saveBody('INBOX', 1, Buffer.from('abc'), 'abc')
  assert.deepEqual(s.counts(), { folders: 1, messages: 2, bodies: 1, bytes: 3 })
  s.close()
})
