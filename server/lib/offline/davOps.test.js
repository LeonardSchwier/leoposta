import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { queuePut, queueDelete, flushDavOutbox, supersedeMoves } from './davOps.js'
import { queueSave, queueRemove } from './davQueue.js'
import { uidHrefs } from '../davNames.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-davops-'))
const acct = { id: 'a1', email: 'erika@example.test' }
const COL = '/dav/cal/work/'
const SOURCE_ELSEWHERE = '/dav/cal/elsewhere/n.ics'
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
  const d = live({ [`${COL}n.ics`]: { data: ics('n', 'New'), etag: 'x1' } })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 1, failed: 0 })
  assert.deepEqual(d.calls.map((c) => c[0]), ['PUT', 'GET'])
  assert.equal(d.files.size, 1)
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

function live(initial = {}) {
  const files = new Map(Object.entries(initial))
  const calls = []
  let n = 0
  return {
    files,
    calls,
    async request(method, urlPath, body, ct, _acct, _depth, headers = {}) {
      calls.push([method, urlPath, headers['If-Match']])
      const file = files.get(urlPath)
      if (headers['If-None-Match'] && file) throw status(412)
      if (headers['If-Match'] && headers['If-Match'] !== `"${file?.etag}"`) throw status(412)
      if (method !== 'PUT' && !file) throw status(404)
      if (method === 'GET') return { body: file.data, headers: { etag: `"${file.etag}"` } }
      if (method === 'DELETE') { files.delete(urlPath); return { headers: {} } }
      const etag = `s${++n}`
      files.set(urlPath, { data: body, etag })
      return { headers: { etag: `"${etag}"` } }
    },
  }
}

const A = `${COL}a.ics`
const N = `${COL}n.ics`
const put = (s, href, data, extra = {}) => queuePut(s, { kind: 'calendar', collection: COL, href, uid: 'n', data, etag: '', ...extra })
const del = (s, href, etag = '') => queueDelete(s, { kind: 'calendar', collection: COL, href, etag })
const flush = (s, d) => flushDavOutbox({ acct, store: s, dav: d })

for (const kind of ['calendar', 'card', 'task']) {
  test(`${kind}: edited and then deleted offline is deleted on the server, with the ETag of the edit`, async () => {
    const s = seeded()
    queuePut(s, { kind, collection: COL, href: A, uid: 'a', data: ics('a', 'Moved'), etag: 'e1' })
    queueDelete(s, { kind, collection: COL, href: A, etag: 'e1' })
    const d = live({ [A]: { data: ics('a', 'Planning'), etag: 'e1' } })
    assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
    assert.deepEqual(d.calls, [['PUT', A, '"e1"'], ['DELETE', A, '"s1"']])
    assert.equal(d.files.size, 0)
    s.close()
  })
}

test('created, edited and already on the server: the edit is applied, not dropped', async () => {
  const s = seeded()
  put(s, N, ics('n', 'First'), { create: true })
  put(s, N, ics('n', 'Second'))
  const d = live({ [N]: { data: ics('n', 'First'), etag: 'x1' } })
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.match(d.files.get(N).data, /Second/)
  assert.equal(d.files.size, 1)
  s.close()
})

test('created and deleted offline is gone from the server whether or not the create had reached it', async () => {
  for (const initial of [{}, { [N]: { data: ics('n', 'First'), etag: 'x1' } }]) {
    const s = seeded()
    put(s, N, ics('n', 'First'), { create: true })
    del(s, N)
    const d = live(initial)
    await flush(s, d)
    assert.equal(d.files.size, 0)
    assert.equal(s.failedOps().length, 0)
    s.close()
  }
})

test('a create that meets another object never deletes it', async () => {
  const s = seeded()
  put(s, N, ics('n', 'Mine'), { create: true })
  del(s, N)
  const d = live({ [N]: { data: ics('n', 'Somebody else'), etag: 'x1' } })
  await flush(s, d)
  assert.equal(d.files.size, 1)
  assert.match(s.failedOps()[0].error, /not deleted/)
  s.close()
})

test('a delete that depends on another is not sent when that one fails', async () => {
  const s = seeded()
  s.setCollections('task', [{ href: COL, name: 'Home' }])
  const parent = queueDelete(s, { kind: 'task', collection: COL, href: A, etag: 'old' })
  queueDelete(s, { kind: 'task', collection: COL, href: N, etag: 'n1', after: parent })
  const d = live({ [A]: { data: 'x', etag: 'e9' }, [N]: { data: 'y', etag: 'n1' } })
  assert.deepEqual(await flush(s, d), { done: 0, failed: 2 })
  assert.equal(d.files.size, 2)
  assert.deepEqual(d.calls, [['DELETE', A, '"old"']])
  s.close()
})

test('a conflict copy replaces a folded UID literally and preserves other properties', async () => {
  const s = seeded()
  const data = ics('meeting-$$', 'Mine').replace('UID:meeting-$$', () => 'uid:meeting-\r\n $$\r\nUID-EXTRA:keep')
  put(s, A, data, { uid: 'meeting-$$', etag: 'old' })
  const d = server({ [`PUT ${A}`]: status(412) })
  await flush(s, d)
  const copy = d.calls[1]
  assert.match(copy.body, /UID:meeting-\$\$-offline-[0-9a-f]{8}\r\nUID-EXTRA:keep/)
  s.close()
})

test('the file name of a conflict copy does not take over characters of the UID that a server refuses in a path', async () => {
  const uid = `tag:meeting,'$*?"\``
  const s = seeded()
  put(s, A, ics(uid, 'Mine'), { uid, etag: 'old' })
  const d = server({ [`PUT ${A}`]: status(412) })
  await flush(s, d)
  const copy = d.calls[1]
  assert.match(copy.urlPath.slice(COL.length), /^offline-[0-9a-f]{16}\.ics$/)
  assert.ok(copy.body.includes(`UID:${uid}-offline-`))
  s.close()
})

test('no unconditional delete is sent without a recorded ETag', async () => {
  const s = seeded()
  del(s, A)
  const d = live({ [A]: { data: ics('a', 'Newer'), etag: 'new' } })
  assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
  assert.equal(d.files.size, 1)
  s.close()
})

const alarms = (a, b) => ics('a', 'Plan').replace('END:VEVENT', [
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Pack', 'TRIGGER:' + a, 'END:VALARM',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Leave', 'TRIGGER:' + b, 'END:VALARM', 'END:VEVENT'
].join('\r\n'))

test('regrouping alarm triggers after a PUT with no ETag keeps the newer calendar data', async () => {
  const s = seeded()
  put(s, A, alarms('-PT30M', '-PT10M'), { etag: 'e1' })
  del(s, A, 'e1')
  const d = live({ [A]: { data: ics('a', 'Planning'), etag: 'e1' } })
  const request = d.request
  d.request = async (...args) => {
    const result = await request(...args)
    if (args[0] !== 'PUT') return result
    d.files.set(A, { data: alarms('-PT10M', '-PT30M'), etag: 'e3' })
    return { headers: {} }
  }
  await flush(s, d)
  assert.equal(d.files.get(A)?.data, alarms('-PT10M', '-PT30M'))
  assert.equal(s.failedOps().length, 1)
  s.close()
})

test('an uncertain create followed by delete respects the boundaries of each alarm', async () => {
  const s = seeded()
  put(s, N, alarms('-PT30M', '-PT10M'), { create: true, uid: 'a' })
  del(s, N)
  const d = live({ [N]: { data: alarms('-PT10M', '-PT30M'), etag: 'e2' } })
  await flush(s, d)
  assert.equal(d.files.get(N)?.data, alarms('-PT10M', '-PT30M'))
  assert.equal(s.failedOps().length, 1)
  s.close()
})

test('a PUT without an ETag cannot authorize deleting an intervening edit', async () => {
  const s = seeded()
  put(s, A, ics('a', 'Mine'), { etag: 'e1' })
  del(s, A, 'e1')
  const d = live({ [A]: { data: ics('a', 'Planning'), etag: 'e1' } })
  const request = d.request
  d.request = async (...args) => {
    const result = await request(...args)
    if (args[0] !== 'PUT') return result
    d.files.set(A, { data: ics('a', 'Newer'), etag: 'e3' })
    return { headers: {} }
  }
  await flush(s, d)
  assert.match(d.files.get(A)?.data ?? '', /Newer/)
  assert.equal(s.failedOps().length, 1)
  s.close()
})

test('an offline create whose UID the server refuses as a name moves to the other name, with the delete queued after it', async () => {
  const s = seeded()
  const uid = 'a$b@example.test'
  const [own, fallback] = uidHrefs(COL, uid, '.ics')
  queueSave(s, { kind: 'calendar', collection: COL, uid, data: ics(uid, 'New'), create: true })
  const d = server({ [`PUT ${own}`]: status(400) })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 1, failed: 0 })
  assert.deepEqual(d.calls.map((c) => [c.urlPath, c.headers['If-None-Match']]), [[own, '*'], [fallback, '*']])
  assert.deepEqual(s.davObjects('calendar', COL).map((o) => o.href), [`${COL}a.ics`, fallback])
  assert.deepEqual(queueSave(s, { kind: 'calendar', collection: COL, uid, data: ics(uid, 'Again'), create: true }), { conflict: 'This event is already in your calendar.' })
  queueSave(s, { kind: 'calendar', collection: COL, uid, href: own, data: ics(uid, 'Moved') })
  assert.deepEqual(s.pending().map((o) => o.payload.href), [fallback])
  assert.deepEqual(queueRemove(s, { kind: 'calendar', collection: COL, uid }), { success: true, queued: true })
  assert.deepEqual(s.pending().map((o) => [o.kind, o.payload.href]), [['dav-put', fallback], ['dav-delete', fallback]])
  s.close()
})

test('an event created and deleted offline whose UID the server refuses as a name is created and deleted under the other name', async () => {
  const s = seeded()
  const uid = 'a$b@example.test'
  const [own, fallback] = uidHrefs(COL, uid, '.ics')
  queueSave(s, { kind: 'calendar', collection: COL, uid, data: ics(uid, 'New'), create: true })
  queueRemove(s, { kind: 'calendar', collection: COL, uid })
  const d = server({ [`PUT ${own}`]: status(400) })
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d }), { done: 2, failed: 0 })
  assert.deepEqual(d.calls.map((c) => [c.method, c.urlPath]), [['PUT', own], ['PUT', fallback], ['DELETE', fallback]])
  assert.equal(s.pending().length, 0)
  s.close()
})

const vcf = (uid, name) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\nEND:VCARD\r\n`
const vtodo = (uid, summary) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:${uid}\r\nSUMMARY:${summary}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`
const MAKE = { calendar: [ics, '.ics'], task: [vtodo, '.ics'], card: [vcf, '.vcf'] }

for (const [kind, [make, ext]] of Object.entries(MAKE)) {
  const [own, fallback] = uidHrefs(COL, 'n', ext)
  const create = (s) => queuePut(s, { kind, collection: COL, href: own, uid: 'n', data: make('n', 'Mine'), etag: '', create: true })

  test(`${kind}: a create that finds another object under its name keeps both, ours under the other name`, async () => {
    const s = seeded()
    create(s)
    const d = live({ [own]: { data: make('other', 'Theirs'), etag: 'x1' } })
    assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
    assert.equal(d.files.get(own).data, make('other', 'Theirs'))
    assert.equal(d.files.get(fallback).data, make('n', 'Mine'))
    assert.equal(s.pending().length, 0)
    s.close()
  })

  test(`${kind}: a create that finds the same UID with other content keeps ours as a visible copy`, async () => {
    const s = seeded()
    create(s)
    const d = live({ [own]: { data: make('n', 'Theirs'), etag: 'x1' } })
    assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
    assert.equal(d.files.size, 2)
    assert.equal(d.files.get(own).data, make('n', 'Theirs'))
    assert.ok([...d.files.values()].some((f) => f.data.includes('Mine') && f.data.includes('UID:n-offline-')))
    assert.match(s.failedOps()[0].error, /saved as a separate copy/)
    s.close()
  })

  test(`${kind}: a create the server stored with additions of its own is done without a copy`, async () => {
    const s = seeded()
    create(s)
    const stored = make('n', 'Mine').replace(`UID:n\r\n`, 'UID:n\r\nDTSTAMP:20260101T000000Z\r\nX-SERVER-NOTE:1\r\n')
    const d = live({ [own]: { data: stored, etag: 'x1' } })
    assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
    assert.equal(d.files.size, 1)
    assert.equal(s.pending().length, 0)
    s.close()
  })
}

test('a create under a taken name that is not made from the UID is kept as a visible copy', async () => {
  const s = seeded()
  put(s, A, ics('n', 'Mine'), { create: true })
  const d = live({ [A]: { data: ics('a', 'Planning'), etag: 'e1' } })
  assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
  assert.equal(d.files.size, 2)
  assert.match(s.failedOps()[0].error, /saved as a separate copy/)
  s.close()
})

test('a create whose check fails stays queued, with what was queued after it for the same object', async () => {
  const s = seeded()
  put(s, N, ics('n', 'Mine'), { create: true })
  del(s, N)
  put(s, A, ics('a', 'Moved'), { etag: 'e1' })
  const d = live({ [N]: { data: ics('n', 'Mine'), etag: 'x1' }, [A]: { data: ics('a', 'Planning'), etag: 'e1' } })
  const request = d.request
  d.request = async (...args) => {
    if (args[0] === 'GET') throw status(500)
    return request(...args)
  }
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.deepEqual(s.pending().map((o) => [o.kind, o.payload.href]), [['dav-put', N], ['dav-delete', N]])
  assert.match(s.pending()[0].lastError, /500/)
  assert.equal(d.files.get(N).data, ics('n', 'Mine'))
  d.request = request
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.equal(d.files.has(N), false)
  s.close()
})

test('a create whose check cannot reach the server stays queued and stops the replay', async () => {
  const s = seeded()
  put(s, N, ics('n', 'Mine'), { create: true })
  const d = server({ [`PUT ${N}`]: status(412), [`GET ${N}`]: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })
  await assert.rejects(flush(s, d), /ECONNREFUSED/)
  assert.deepEqual(s.pending().map((o) => o.attempts), [1])
  s.close()
})

test('a new object saved without the create mark is replayed as a create', async () => {
  const s = seeded()
  s.setCollections('card', [{ href: COL, name: 'People' }])
  queueSave(s, { kind: 'card', collection: COL, uid: 'n', data: vcf('n', 'Mine') })
  assert.equal(s.pending()[0].payload.create, true)
  const [own] = uidHrefs(COL, 'n', '.vcf')
  const d = live({ [own]: { data: vcf('n', 'Mine'), etag: 'x1' } })
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.equal(d.files.size, 1)
  s.close()
})

const unreadable = (d, code = 403) => {
  const request = d.request
  d.request = async (...args) => {
    if (args[0] === 'GET') throw status(code)
    return request(...args)
  }
  return d
}

test('a create whose check keeps failing ends as a visible copy after a bounded number of attempts', async () => {
  for (const code of [403, 404, 500]) {
    const s = seeded()
    put(s, N, ics('n', 'Mine'), { create: true })
    const d = unreadable(live({ [N]: { data: ics('n', 'Theirs'), etag: 'x1' } }), code)
    for (let i = 0; i < 4; i++) assert.deepEqual(await flush(s, d), { done: 0, failed: 0 })
    assert.equal(s.pending().length, 1)
    assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
    assert.equal(s.pending().length, 0)
    assert.ok([...d.files.values()].some((f) => f.data.includes('SUMMARY:Mine')))
    assert.match(s.failedOps()[0].error, /saved as a separate copy/)
    s.close()
  }
})

test('a create that cannot be checked or copied fails with a reason and is marked as kept only here', async () => {
  const s = seeded()
  put(s, N, ics('n', 'Mine'), { create: true })
  const d = unreadable(live({ [N]: { data: ics('n', 'Theirs'), etag: 'x1' } }))
  const request = d.request
  d.request = async (...args) => {
    if (args[0] === 'PUT' && args[1] !== N) throw status(403)
    return request(...args)
  }
  for (let i = 0; i < 5; i++) await flush(s, d)
  assert.equal(s.pending().length, 0)
  assert.match(s.failedOps()[0].error, /kept on this computer until you dismiss/)
  assert.equal(s.failedOps()[0].payload.unsaved, true)
  assert.match(s.failedOps()[0].payload.data, /SUMMARY:Mine/)
  s.close()
})

const stamped = (data) => data.replace('UID:n\r\n', 'UID:n\r\nDTSTAMP:20260101T000000Z\r\nLAST-MODIFIED:20260101T000000Z\r\n')

test('a create whose answer was lost, stored with time stamps and then edited, is updated in place', async () => {
  const s = seeded()
  put(s, N, ics('n', 'First'), { create: true })
  put(s, N, ics('n', 'Second'))
  const d = live({ [N]: { data: stamped(ics('n', 'First')), etag: 'x1' } })
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.equal(d.files.size, 1)
  assert.match(d.files.get(N).data, /SUMMARY:Second/)
  s.close()
})

test('an edit after a lost answer never overwrites a property added by someone else', async () => {
  const s = seeded()
  put(s, N, ics('n', 'First'), { create: true })
  put(s, N, ics('n', 'Second'))
  const theirs = ics('n', 'First').replace('UID:n\r\n', 'UID:n\r\nX-NOTE:theirs\r\n')
  const d = live({ [N]: { data: theirs, etag: 'x1' } })
  assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
  assert.equal(d.files.get(N).data, theirs)
  assert.equal(d.files.size, 2)
  s.close()
})

for (const [original, changed] of [
  ['N:Muster;Erika;;;', 'N:Muster\\;Erika;;;'],
  ['ORG:Studio\\;Desk', 'ORG:Studio;Desk'],
  ['CATEGORIES:Work,Planning', 'CATEGORIES:Work\\,Planning'],
  ['ADR:;;Park;Town;;;', 'ADR:;;Park\\;Town;;;'],
]) {
  test('a change in ' + original.split(':')[0] + ' boundaries keeps both contacts after a lost reply', async () => {
    const s = seeded()
    const href = COL + 'n.vcf'
    const card = (field, name) => ['BEGIN:VCARD', 'VERSION:3.0', 'UID:n', 'FN:' + name, field, 'END:VCARD', ''].join('\r\n')
    const remote = card(changed, 'Erika')
    const d = live({ [href]: { data: remote, etag: 'x1' } })
    put(s, href, card(original, 'Erika'), { kind: 'card', create: true })
    put(s, href, card(original, 'Local'), { kind: 'card' })
    assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
    assert.equal(d.files.get(href).data, remote)
    assert.equal(d.files.size, 2)
    assert.ok([...d.files.values()].some((file) => file.data.includes('FN:Local')))
    s.close()
  })
}

test('a move that finds the same event with more on it keeps the moved one as a copy, also after a further edit', async () => {
  for (const edited of [false, true]) {
    const s = seeded()
    const [own] = uidHrefs(COL, 'n', '.ics')
    queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE_ELSEWHERE })
    if (edited) queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: own, data: ics('n', 'Moved on') })
    const more = ics('n', edited ? 'Moved on' : 'Moved').replace('UID:n\r\n', 'UID:n\r\nLOCATION:Room 1\r\n')
    const d = live({ [own]: { data: more, etag: 'x1' } })
    assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
    assert.equal(d.files.get(own).data, more)
    assert.equal(d.files.size, 2)
    s.close()
  }
})

test('a move that had reached the server is done, whatever stamps the server added', async () => {
  const s = seeded()
  const [own] = uidHrefs(COL, 'n', '.ics')
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE_ELSEWHERE })
  const d = live({ [own]: { data: stamped(ics('n', 'Moved')), etag: 'x1' } })
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.equal(d.files.size, 1)
  s.close()
})

const OTHER = '/dav/cal/home/'
const SOURCE = `${OTHER}n.ics`
const TARGET = uidHrefs(COL, 'n', '.ics')[0]
const MOVE_KEPT = 'The event could not be moved to the other calendar, so it was kept where it was.'

function moving() {
  const s = seeded()
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  s.upsertObjects('calendar', OTHER, [{ href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE })
  queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, moved: true })
  return s
}

const origin = (extra = {}) => live({ [SOURCE]: { data: ics('n', 'Moving'), etag: 'h1' }, ...extra })
const shown = (s) => s.davObjects('calendar', OTHER).map((o) => o.href)
const failing = (d, method, path, err) => {
  const request = d.request
  d.request = async (...args) => {
    if (args[0] === method && args[1] === path) throw err
    return request(...args)
  }
  return () => { d.request = request }
}

test('a move deletes the source only after the create in the target, and hides it meanwhile', async () => {
  const s = moving()
  assert.deepEqual(shown(s), [])
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['PUT', TARGET], ['DELETE', SOURCE]])
  assert.deepEqual(shown(s), [])
  s.close()
})

test('a refused create of a move keeps the source on the server and in the copy, and says why', async () => {
  const s = moving()
  const d = origin()
  failing(d, 'PUT', TARGET, status(403))
  assert.deepEqual(await flush(s, d), { done: 0, failed: 2 })
  assert.equal(d.files.has(SOURCE), true)
  assert.deepEqual(shown(s), [SOURCE])
  assert.deepEqual(s.failedOps().map((o) => o.kind), ['dav-put', 'dav-delete'])
  assert.equal(s.failedOps()[1].error, MOVE_KEPT)
  assert.equal(s.pending().length, 0)
  s.close()
})

test('the source of a refused move is kept also when the failed entry was dismissed before the delete ran', async () => {
  const s = moving()
  s.failOp(s.pending()[0].id, 'refused')
  s.dismissFailed()
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
  assert.equal(d.files.has(SOURCE), true)
  assert.deepEqual(shown(s), [SOURCE])
  s.close()
})

test('the source of a move is kept when the process stopped right after the create failed', async () => {
  const s = moving()
  s.failOp(s.pending()[0].id, 'refused')
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 0, failed: 1 })
  assert.equal(d.files.has(SOURCE), true)
  s.close()
})

test('a held create of a move leaves the source in place, and releases it when it gets through', async () => {
  const s = moving()
  const d = origin({ [TARGET]: { data: ics('n', 'Moved'), etag: 'x1' } })
  const restore = failing(d, 'GET', TARGET, status(500))
  assert.deepEqual(await flush(s, d), { done: 0, failed: 0 })
  assert.equal(d.files.has(SOURCE), true)
  assert.deepEqual(shown(s), [SOURCE])
  assert.equal(s.pending().length, 2)
  restore()
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.equal(d.files.has(SOURCE), false)
  assert.deepEqual(shown(s), [])
  s.close()
})

test('a move whose create is given up as a failed entry keeps the source; a saved copy lets it go', async () => {
  for (const refused of [true, false]) {
    const s = moving()
    const d = origin({ [TARGET]: { data: ics('n', 'Theirs'), etag: 'x1' } })
    failing(d, 'GET', TARGET, status(403))
    if (refused) {
      const request = d.request
      d.request = async (...args) => {
        if (args[0] === 'PUT' && args[1] !== TARGET) throw status(403)
        return request(...args)
      }
    }
    for (let i = 0; i < 5; i++) await flush(s, d)
    assert.equal(s.pending().length, 0)
    assert.equal(d.files.has(SOURCE), refused)
    assert.deepEqual(shown(s), refused ? [SOURCE] : [])
    s.close()
  }
})

test('a move onto a different event of the same UID saves a copy and then deletes the source', async () => {
  const s = moving()
  const d = origin({ [TARGET]: { data: ics('n', 'Theirs'), etag: 'x1' } })
  await flush(s, d)
  assert.equal(d.files.has(SOURCE), false)
  assert.equal(d.files.size, 2)
  s.close()
})

test('a further offline edit of the moved event keeps the source delete behind the newest create', async () => {
  for (const refused of [false, true]) {
    const s = moving()
    queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, data: ics('n', 'Moved on') })
    assert.deepEqual(s.pending().map((o) => o.kind), ['dav-put', 'dav-delete'])
    const d = origin()
    if (refused) failing(d, 'PUT', TARGET, status(403))
    await flush(s, d)
    assert.equal(d.files.has(SOURCE), refused)
    assert.equal(d.files.has(TARGET), !refused)
    s.close()
  }
})

test('a delete that is not part of the move is not held back by a failed one', () => {
  const s = seeded()
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  s.upsertObjects('calendar', OTHER, [{ href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE })
  s.failOp(s.pending()[0].id, 'refused')
  const remove = { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE }
  assert.deepEqual(queueRemove(s, { ...remove, moved: true }), { conflict: MOVE_KEPT })
  assert.deepEqual(queueRemove(s, remove), { success: true, queued: true })
  assert.equal(s.pending()[0].payload.waitsFor, undefined)
  s.close()
})

test('the order of a move survives a restart between queueing, create and delete', async () => {
  const dir = tmp()
  let s = openStore(dir)
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  s.upsertObjects('calendar', OTHER, [{ href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE })
  queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, moved: true })
  s.close()
  const d = origin()
  let asked = 0
  s = openStore(dir)
  assert.deepEqual(await flushDavOutbox({ acct, store: s, dav: d, shouldStop: () => asked++ > 0 }), { done: 1, failed: 0 })
  assert.equal(d.files.has(SOURCE), true)
  s.close()
  s = openStore(dir)
  assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
  assert.equal(d.files.has(SOURCE), false)
  s.close()
})

const moveAgain = (s, collection = COL) => {
  queueSave(s, { kind: 'calendar', collection, uid: 'n', data: ics('n', 'Moved again'), from: SOURCE })
  return queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, moved: true })
}

test('after a refused move a new move of the same event deletes the source, with the failed entry not dismissed', async () => {
  for (const collection of [COL, '/dav/cal/third/']) {
    const s = moving()
    s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }, { href: '/dav/cal/third/', name: 'Third' }])
    const d = origin()
    const restore = failing(d, 'PUT', TARGET, status(403))
    await flush(s, d)
    restore()
    assert.deepEqual(moveAgain(s, collection), { success: true, queued: true })
    assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
    assert.equal(d.files.has(SOURCE), false)
    assert.equal(d.files.size, 1)
    s.close()
  }
})

test('a move made again before the delete of the refused one ran takes that delete over', async () => {
  const s = moving()
  s.failOp(s.pending()[0].id, 'refused')
  assert.deepEqual(moveAgain(s, '/dav/cal/work/'), { success: true, queued: true })
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.equal(d.files.has(SOURCE), false)
  assert.equal(s.failedOps().length, 1)
  s.close()
})

test('a plain delete of the source of a pending move is queued, not refused, and stays behind the create', async () => {
  for (const refused of [false, true]) {
    const s = moving()
    assert.deepEqual(queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE }), { success: true, queued: true })
    assert.deepEqual(s.pending().map((o) => o.kind), ['dav-put', 'dav-delete'])
    const d = origin()
    if (refused) failing(d, 'PUT', TARGET, status(403))
    await flush(s, d)
    assert.equal(d.files.has(SOURCE), refused)
    s.close()
  }
})

test('a delete of a source that is not in the copy is queued behind the pending move and never runs unconditionally', async () => {
  const s = seeded()
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE })
  assert.deepEqual(queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, moved: true }), { success: true, queued: true })
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 1, failed: 1 })
  assert.equal(d.files.has(SOURCE), true)
  s.close()
})

function editedTarget() {
  const s = seeded()
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  s.upsertObjects('calendar', OTHER, [{ href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  s.upsertObjects('calendar', COL, [{ href: TARGET, etag: 'x1', uid: 'n', data: ics('n', 'Theirs') }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, data: ics('n', 'Edited') })
  return s
}

test('a move onto an event with a queued edit still keeps the source until the create has succeeded', async () => {
  for (const refused of [true, false]) {
    const s = editedTarget()
    queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'Moved'), from: SOURCE })
    queueRemove(s, { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, moved: true })
    const d = origin({ [TARGET]: { data: ics('n', 'Theirs'), etag: 'x1' } })
    if (refused) failing(d, 'PUT', TARGET, status(403))
    await flush(s, d)
    assert.equal(d.files.has(SOURCE), refused)
    assert.deepEqual(shown(s), refused ? [SOURCE] : [])
    s.close()
  }
})

test('a later plain edit of a moved event keeps its source, and stays out of the way once superseded', () => {
  const s = moving()
  const edit = () => queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, data: ics('n', 'Moved on') })
  edit()
  assert.equal(s.pending()[0].payload.from, SOURCE)
  supersedeMoves(s, SOURCE)
  edit()
  assert.equal(s.pending().find((o) => o.kind === 'dav-put').payload.superseded, true)
  s.close()
})
