import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { queuePut, queueDelete, flushDavOutbox } from './davOps.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-davops-'))
const acct = { id: 'a1', email: 'erika@example.test' }
const COL = '/dav/cal/work/'
const ics = (uid, summary) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20240301T100000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR`

function seeded() {
  const s = openStore(tmp())
  s.setCollections('calendar', [{ href: COL, name: 'Work' }])
  s.upsertObjects('calendar', COL, [{ href: `${COL}a.ics`, etag: 'e1', uid: 'a', data: ics('a', 'Planning') }])
  return s
}

function server(script = {}) {
  const calls = []
  return {
    calls,
    async request(method, urlPath, body, ct, _acct, _depth, headers = {}) {
      calls.push({ method, urlPath, body, headers })
      const fail = script[`${method} ${urlPath}`]
      if (fail) throw fail
      return { status: 201, body: '', headers: { etag: '"new1"' } }
    },
    async resolveBase() { return { basePath: '/dav/' } },
  }
}
const status = (code) => Object.assign(new Error(`DAV → ${code}`), { davStatus: code })

test('a new event is in the copy at once and queued as a create', () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}n.ics`, uid: 'n', data: ics('n', 'New'), etag: '' })
  assert.deepEqual(s.davObjects('calendar', COL).map((o) => o.href), [`${COL}a.ics`, `${COL}n.ics`])
  assert.deepEqual(s.pending().map((o) => [o.kind, o.folder, o.payload.href, o.payload.etag]), [['dav-put', COL, `${COL}n.ics`, '']])
  s.close()
})

test('an edit replaces the stored object and a delete removes it, both queued', () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'Moved'), etag: 'e1' })
  assert.match(s.davObjects('calendar', COL)[0].data, /Moved/)
  queueDelete(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, etag: 'e1' })
  assert.equal(s.davObjects('calendar', COL).length, 0)
  assert.deepEqual(s.pending().map((o) => o.kind), ['dav-put', 'dav-delete'])
  s.close()
})

test('replay sends a create with If-None-Match, an edit with If-Match, and keeps the new ETag', async () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}n.ics`, uid: 'n', data: ics('n', 'New'), etag: '' })
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'Moved'), etag: 'e1' })
  const d = server()
  const r = await flushDavOutbox({ acct, store: s, dav: d })
  assert.deepEqual(r, { done: 2, failed: 0 })
  assert.deepEqual(d.calls.map((c) => [c.method, c.headers['If-None-Match'], c.headers['If-Match']]), [['PUT', '*', undefined], ['PUT', undefined, '"e1"']])
  assert.equal(s.davObjects('calendar', COL).find((o) => o.href.endsWith('a.ics')).etag, 'new1')
  assert.equal(s.pending().length, 0)
  s.close()
})

test('a change made elsewhere meanwhile keeps the edit as a separate copy and says so', async () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'My edit'), etag: 'e1' })
  const d = server({ [`PUT ${COL}a.ics`]: status(412) })
  const r = await flushDavOutbox({ acct, store: s, dav: d })
  assert.deepEqual(r, { done: 0, failed: 1 })
  const copy = d.calls[1]
  assert.equal(copy.headers['If-None-Match'], '*')
  assert.notEqual(copy.urlPath, `${COL}a.ics`)
  assert.match(copy.body, /SUMMARY:My edit/)
  assert.doesNotMatch(copy.body, /UID:a\r?\n/)
  assert.match(s.failedOps()[0].error, /saved as a separate copy/)
  s.close()
})

test('an event deleted elsewhere while it was edited here comes back as a copy', async () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'My edit'), etag: 'e1' })
  const r = await flushDavOutbox({ acct, store: s, dav: server({ [`PUT ${COL}a.ics`]: status(404) }) })
  assert.deepEqual(r, { done: 0, failed: 1 })
  assert.match(s.failedOps()[0].error, /deleted on the server/)
  s.close()
})

test('a delete is sent with If-Match; gone already counts as done; changed elsewhere is kept and reported', async () => {
  const s = seeded()
  queueDelete(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, etag: 'e1' })
  const d = server()
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 1, failed: 0 })
  assert.deepEqual([d.calls[0].method, d.calls[0].headers['If-Match']], ['DELETE', '"e1"'])

  queueDelete(s, { kind: 'calendar', collection: COL, href: `${COL}x.ics`, etag: 'e5' })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: server({ [`DELETE ${COL}x.ics`]: status(404) }) }), { done: 1, failed: 0 })

  queueDelete(s, { kind: 'calendar', collection: COL, href: `${COL}y.ics`, etag: 'e6' })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: server({ [`DELETE ${COL}y.ics`]: status(412) }) }), { done: 0, failed: 1 })
  assert.match(s.failedOps()[0].error, /not deleted/)
  s.close()
})

test('an unreachable server stops the replay and keeps every change pending', async () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}n.ics`, uid: 'n', data: ics('n', 'New'), etag: '' })
  const down = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
  await assert.rejects(flushDavOutbox({ acct, store: s, dav: server({ [`PUT ${COL}n.ics`]: down }) }), /ECONNREFUSED/)
  assert.deepEqual(s.pending().map((o) => o.attempts), [1])
  s.close()
})

test('a create whose event is already on the server is done, without a second copy', async () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}n.ics`, uid: 'n', data: ics('n', 'New'), etag: '', create: true })
  const d = server({ [`PUT ${COL}n.ics`]: status(412) })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 1, failed: 0 })
  assert.equal(d.calls.length, 1)
  assert.equal(s.pending().length, 0)
})

test('mail changes are left alone by the DAV replay', async () => {
  const s = seeded()
  s.setFolder('INBOX', { uidvalidity: 1, uidnext: 2 })
  s.enqueue({ kind: 'flags', folder: 'INBOX', uid: 1, payload: { add: ['\\Seen'], remove: [] } })
  const d = server()
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 0, failed: 0 })
  assert.equal(s.pending().length, 1)
  s.close()
})

test('a series with changed occurrences keeps all its parts together in the copy', async () => {
  const s = seeded()
  const series = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20240301T100000Z\r\nRRULE:FREQ=DAILY\r\nSUMMARY:Series\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:a\r\nRECURRENCE-ID:20240302T100000Z\r\nDTSTART:20240302T120000Z\r\nSUMMARY:One moved\r\nEND:VEVENT\r\nEND:VCALENDAR`
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: series, etag: 'e1' })
  const d = server({ [`PUT ${COL}a.ics`]: status(412) })
  await flushDavOutbox({ acct, store: s, dav: d })
  const uids = [...d.calls[1].body.matchAll(/^UID:(.+)$/gm)].map((m) => m[1].trim())
  assert.equal(uids.length, 2)
  assert.equal(uids[0], uids[1])
  assert.notEqual(uids[0], 'a')
  s.close()
})

test('a second offline change to one object replaces the first and keeps what the server had', () => {
  const s = seeded()
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'First'), etag: 'e1' })
  queuePut(s, { kind: 'calendar', collection: COL, href: `${COL}a.ics`, uid: 'a', data: ics('a', 'Second'), etag: '' })
  const ops = s.pending()
  assert.equal(ops.length, 1)
  assert.equal(ops[0].payload.etag, 'e1')
  assert.match(ops[0].payload.data, /Second/)
})

test('deleting what still waits to be sent drops the waiting change, and keeps the etag it started from', () => {
  const store = openStore(fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-davdel-')))
  queuePut(store, { kind: 'task', collection: '/c/', href: '/c/new.ics', uid: 'n', data: 'UID:n', create: true })
  queueDelete(store, { kind: 'task', collection: '/c/', href: '/c/new.ics', etag: '' })
  assert.deepEqual(store.pending(), [])
  queuePut(store, { kind: 'task', collection: '/c/', href: '/c/a.ics', uid: 'a', data: 'UID:a', etag: 'e1' })
  queueDelete(store, { kind: 'task', collection: '/c/', href: '/c/a.ics', etag: 'e1' })
  assert.deepEqual(store.pending().map((o) => [o.kind, o.payload.etag]), [['dav-delete', 'e1']])
  store.close()
})
