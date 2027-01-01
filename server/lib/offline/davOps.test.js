import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { queuePut, queueDelete, flushDavOutbox, supersedeMoves } from './davOps.js'
import { queueSave, queueRemove, CHANGED, calendarUpdate, blocksMove, retryCalendarMove } from './davQueue.js'
import { uidHrefs } from '../davNames.js'
import { eventOverlay } from './read.js'

const digest = (data) => data === undefined ? undefined : createHash('sha256').update(data).digest('hex')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-davops-'))
const acct = { id: 'a1', email: 'erika@example.test' }
const COL = '/dav/cal/work/'
const SOURCE_ELSEWHERE = '/dav/cal/elsewhere/n.ics'
const ics = (uid, summary) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20240301T100000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR`

function seeded() {
  const s = openStore(tmp())
  s.setCollections('calendar', [{ href: COL, name: 'Work' }])
  s.upsertObjects('calendar', COL, [{ verified: true, href: `${COL}a.ics`, etag: 'e1', uid: 'a', data: ics('a', 'Planning') }])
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
  s.upsertObjects('calendar', COL, [{ verified: true, href: A, uid: 'a', etag: 'old', data: ics('a', 'Original') }])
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
  s.upsertObjects('calendar', COL, [{ verified: true, href: A, uid: 'a', etag: 'old', data: ics('a', 'Original') }])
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
  queueSave(s, { kind: 'calendar', collection: COL, uid, href: own, seen: 'new1', data: ics(uid, 'Moved') })
  assert.deepEqual(s.pending().map((o) => o.payload.href), [fallback])
  assert.deepEqual(queueRemove(s, { kind: 'calendar', collection: COL, uid, draftRevision: digest(ics(uid, 'Moved')) }), { success: true, queued: true })
  assert.deepEqual(s.pending().map((o) => [o.kind, o.payload.href]), [['dav-put', fallback], ['dav-delete', fallback]])
  s.close()
})

test('an event created and deleted offline whose UID the server refuses as a name is created and deleted under the other name', async () => {
  const s = seeded()
  const uid = 'a$b@example.test'
  const [own, fallback] = uidHrefs(COL, uid, '.ics')
  queueSave(s, { kind: 'calendar', collection: COL, uid, data: ics(uid, 'New'), create: true })
  queueRemove(s, { kind: 'calendar', collection: COL, uid, draftRevision: digest(ics(uid, 'New')) })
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
    if (edited) queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: own, draftRevision: digest(ics('n', 'Moved')), data: ics('n', 'Moved on') })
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
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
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

test('a stale event edit cannot bring back the source of a queued move', (t) => {
  const s = moving()
  t.after(() => s.close())
  const pending = s.pending()
  const home = s.davObjects('calendar', OTHER)
  assert.equal(pending.length, 2)
  assert.deepEqual(home, [])
  for (const href of [SOURCE, SOURCE.replace('n.ics', '%6E.ics')]) {
    assert.deepEqual(calendarUpdate(s, href, () => assert.fail()), { conflict: CHANGED })
    const result = queueSave(s, { kind: 'calendar', collection: OTHER, uid: 'n', href, data: ics('n', 'Stale') })
    assert.deepEqual(result, { conflict: CHANGED })
    assert.deepEqual(s.pending(), pending)
    assert.deepEqual(s.davObjects('calendar', OTHER), home)
  }
})

test('explicit recreation after a queued deletion allows editing the new event', (t) => {
  const s = seeded()
  t.after(() => s.close())
  const event = { kind: 'calendar', collection: COL, uid: 'a', href: COL + 'a.ics' }
  assert.equal(queueRemove(s, event).queued, true)
  assert.equal(queueSave(s, { ...event, create: true, data: ics('a', 'New') }).queued, true)
  assert.equal(queueSave(s, { ...event, draftRevision: digest(ics('a', 'New')), data: ics('a', 'Revised') }).queued, true)
  assert.deepEqual(s.pending().map((op) => op.kind), ['dav-delete', 'dav-put'])
  assert.equal(s.davObjects('calendar', COL).at(0).data, ics('a', 'Revised'))
})

test('editing a queued move target when DAV returns replays one revised event', async (t) => {
  const s = moving()
  t.after(() => s.close())
  const d = origin()
  const data = ics('n', 'Revised')
  const queued = calendarUpdate(s, TARGET, (store, href) => queueSave(store, { kind: 'calendar', collection: COL, uid: 'n', href, draftRevision: digest(ics('n', 'Moved')), data }))
  if (!queued) await d.request('PUT', TARGET, data)
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.deepEqual([...d.files.keys()], [TARGET])
  assert.equal(d.files.get(TARGET).data, data)
})

test('only the latest active move can redirect a live calendar edit into the queue', (t) => {
  const s = moving()
  t.after(() => s.close())
  const unexpected = () => assert.fail()
  assert.equal(calendarUpdate(s, A, unexpected), null)
  assert.equal(calendarUpdate(s, undefined, unexpected), null)
  assert.equal(calendarUpdate(s, TARGET.replace('n.ics', '%6e.ics'), (_store, href) => href), TARGET)
  supersedeMoves(s, SOURCE)
  assert.equal(calendarUpdate(s, TARGET, unexpected), null)
  queueRemove(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, draftRevision: digest(ics('n', 'Moved')) })
  assert.deepEqual(calendarUpdate(s, TARGET, unexpected), { conflict: CHANGED })
})

test('a live calendar read overlays only pending paths and expands the queued series in range', async (t) => {
  const s = moving()
  t.after(() => s.close())
  const query = { calendar: COL, start: '2024-03-01', end: '2024-03-03' }
  const fresh = { href: A, summary: 'Fresh on server' }
  const stale = { href: TARGET.replace('n.ics', '%6e.ics'), summary: 'Old' }
  const liveRows = [fresh, stale]
  const data = ics('n', 'Revised').replace('SUMMARY:', 'RRULE:FREQ=DAILY;COUNT=4\r\nSUMMARY:')
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, draftRevision: digest(ics('n', 'Moved')), data })
  const overlay = eventOverlay(s, query)
  assert.ok(overlay)
  const overlaid = overlay(liveRows)
  assert.deepEqual(overlaid.events.map((ev) => ev.summary), ['Fresh on server', 'Revised', 'Revised', 'Revised'])
  assert.deepEqual(liveRows, [fresh, stale])
  assert.deepEqual(eventOverlay(s, { ...query, calendar: OTHER })([{ href: SOURCE }]).events, [])
  assert.deepEqual(eventOverlay(s, { ...query, start: '2024-04-01', end: '2024-05-01' })(liveRows).events, [fresh])
  assert.equal(eventOverlay(s, { ...query, calendar: '/dav/cal/another/' }), null)
  await flush(s, origin())
  assert.deepEqual(overlay(liveRows), overlaid)
  assert.equal(eventOverlay(s, query), null)
})

test('a stale move from the hidden source cannot add a second destination', (t) => {
  const s = moving()
  t.after(() => s.close())
  const third = '/dav/cal/third/'
  s.setCollections('calendar', [COL, OTHER, third].map((href) => ({ href, name: 'List' })))
  const pending = s.pending()
  const save = () => queueSave(s, { kind: 'calendar', collection: third, uid: 'n', data: ics('n', 'Stale'), from: SOURCE })
  assert.deepEqual(save(), { conflict: CHANGED })
  assert.deepEqual(calendarUpdate(s, undefined, save, SOURCE), { conflict: CHANGED })
  assert.deepEqual(s.pending(), pending)
  assert.deepEqual(s.davObjects('calendar', third), [])
})

test('a second move from the visible destination queues both writes and removes only after both puts', async (t) => {
  const s = moving()
  t.after(() => s.close())
  const third = '/dav/cal/third/'
  const final = third + 'n.ics'
  s.setCollections('calendar', [COL, OTHER, third].map((href) => ({ href, name: 'List' })))
  const d = origin()
  const data = ics('n', 'Final')
  const save = () => queueSave(s, { kind: 'calendar', collection: third, uid: 'n', data, from: TARGET })
  const queued = calendarUpdate(s, undefined, save, TARGET)
  if (!queued) await d.request('PUT', final, data)
  if (blocksMove(s, TARGET, true)) queueRemove(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, draftRevision: digest(ics('n', 'Moved')), moved: true })
  else await d.request('DELETE', TARGET)
  assert.equal(d.calls.length, 0)
  assert.deepEqual(s.pending().map((op) => op.kind), ['dav-put', 'dav-delete', 'dav-put', 'dav-delete'])
  assert.deepEqual(await flush(s, d), { done: 4, failed: 0 })
  assert.deepEqual(d.calls.map((c) => c.slice(0, 2)), [['PUT', TARGET], ['DELETE', SOURCE], ['PUT', final], ['DELETE', TARGET]])
  assert.deepEqual([...d.files.keys()], [final])
  assert.equal(d.files.get(final).data, data)
})

const THIRD = '/dav/cal/third/'
const FINAL = THIRD + 'n.ics'

const moveRequest = (changes = {}) => ({
  kind: 'calendar', collection: COL, uid: 'n', data: ics('n', 'New draft'), from: SOURCE,
  moveSource: { calendar: OTHER, etag: 'h1' }, ...changes,
})

function sourceCopy(dir) {
  const s = openStore(dir)
  s.setCollections('calendar', [COL, OTHER, THIRD].map((href) => ({ href, name: 'List' })))
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  return s
}

test('a submitted local creation proves only its own unchanged calendar, UID and draft after restart', async (t) => {
  const dir = tmp()
  let s = sourceCopy(dir)
  t.after(() => { s.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const { publishedCalendarDraft } = await import('./davQueue.js')
  const move = moveRequest()
  const draft = { calendar: COL, href: TARGET, uid: move.uid, seen: '', draftRevision: digest(move.data) }
  assert.equal(queueSave(s, move).queued, true)
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  s.close()
  s = openStore(dir)
  const check = (changed = {}) => publishedCalendarDraft(s, { ...draft, ...changed })
  assert.equal(check(), d.files.get(TARGET).etag)
  for (const changed of [
    { calendar: OTHER }, { uid: 'other' }, { href: SOURCE }, { href: TARGET + '/extra' },
    { seen: undefined }, { seen: '*' }, { seen: 'other' }, { draftRevision: undefined },
    { draftRevision: digest(move.data + 'changed') }, { draftRevision: [] }
  ]) assert.equal(check(changed), null)
  const id = s.enqueue({ kind: 'dav-delete', folder: COL, uid: 0, payload: { type: 'calendar', href: TARGET } })
  assert.equal(check(), null)
  s.failOp(id, 'Unable to confirm removal')
  assert.equal(check(), null)
  s.dismissFailed()
  assert.equal(check(), d.files.get(TARGET).etag)
  const row = s.davObjects('calendar', COL)[0]
  s.upsertObjects('calendar', COL, [{ ...row, verified: true, etag: 'replacement' }])
  assert.equal(check(), null)
})

test('ordinary remote copies, weak responses and subsequent writes cannot authorize an old draft', async (t) => {
  const { publishedCalendarDraft } = await import('./davQueue.js')
  for (const kind of ['ordinary', 'unverified', 'weak', 'missing', 'next', 'replacement']) {
    const dir = tmp()
    const s = sourceCopy(dir)
    t.after(() => { s.close(); fs.rmSync(dir, { recursive: true, force: true }) })
    const move = moveRequest()
    const draft = { calendar: COL, href: TARGET, uid: move.uid, seen: '', draftRevision: digest(move.data) }
    if (kind === 'ordinary' || kind === 'unverified') {
      s.upsertObjects('calendar', COL, [{ href: TARGET, verified: kind === 'ordinary', etag: 'online', data: move.data, uid: move.uid }])
    } else {
      const d = origin()
      const request = d.request
      d.request = async (...args) => {
        const response = await request(...args)
        if (args[0] === 'PUT' && kind === 'weak') response.headers.etag = 'W/"weak"'
        if (args[0] === 'PUT' && kind === 'missing') delete response.headers.etag
        return response
      }
      assert.equal(queueSave(s, move).queued, true)
      await flush(s, d)
      if (kind === 'next' || kind === 'replacement') {
        const update = { kind: 'calendar', collection: COL, href: TARGET, uid: move.uid, data: move.data, seen: d.files.get(TARGET).etag }
        assert.equal(queueSave(s, update).queued, true)
        if (kind === 'replacement') assert.deepEqual(await flush(s, d), { done: 1, failed: 0 })
      }
    }
    assert.equal(publishedCalendarDraft(s, draft), null, kind)
  }
})

test('two opted-in moves each commit a complete pair and restart leaves exactly one final event', async (t) => {
  const dir = tmp()
  let s = sourceCopy(dir)
  t.after(() => s.close())
  assert.equal(calendarUpdate(s, undefined, () => assert.fail(), SOURCE), null)
  const first = queueSave(s, moveRequest())
  assert.equal(first.queued, true)
  assert.equal(first.sourceQueued, true)
  assert.deepEqual(shown(s), [])
  assert.equal(s.pending().length, 2)
  const draft = ics('n', 'Second draft')
  const save = () => queueSave(s, moveRequest({ collection: THIRD, from: TARGET, draftRevision: digest(ics('n', 'New draft')), data: draft, moveSource: { calendar: COL } }))
  assert.equal(calendarUpdate(s, undefined, save, TARGET).sourceQueued, true)
  s.close()
  s = openStore(dir)
  const [firstPut, firstDelete, secondPut, secondDelete] = s.pending()
  assert.equal(s.pending().length, 4)
  assert.equal(firstDelete.payload.waitsFor, firstPut.id)
  assert.equal(firstDelete.payload.etag, 'h1')
  assert.equal(secondPut.payload.waitsFor, firstPut.id)
  assert.equal(secondDelete.payload.waitsFor, secondPut.id)
  assert.deepEqual(s.davObjects('calendar', COL), [])
  const d = origin()
  assert.deepEqual(await flush(s, d), { done: 4, failed: 0 })
  assert.deepEqual([...d.files.keys()], [FINAL])
  assert.equal(d.files.get(FINAL).data, draft)
  assert.deepEqual(d.calls, [['PUT', TARGET, undefined], ['DELETE', SOURCE, '"h1"'], ['PUT', FINAL, undefined], ['DELETE', TARGET, '"s1"']])
  assert.deepEqual(s.pending(), [])
})

test('queued moves need a matching source address, UID and revision and cannot overwrite a destination', (t) => {
  const s = sourceCopy(tmp())
  t.after(() => s.close())
  const conflict = (fields) => {
    const before = [s.pending(), s.failedOps(), ...[OTHER, COL, THIRD].map((folder) => s.davObjects('calendar', folder))]
    assert.ok(queueSave(s, moveRequest(fields))?.conflict)
    assert.deepEqual([s.pending(), s.failedOps(), ...[OTHER, COL, THIRD].map((folder) => s.davObjects('calendar', folder))], before)
  }
  for (const moveSource of [null, true, {}, { calendar: COL, etag: 'h1' }, { calendar: OTHER },
    { calendar: OTHER, etag: 'other' }, { calendar: OTHER, etag: '' }, { calendar: OTHER, etag: 1 }]) conflict({ moveSource })
  for (const from of ['', OTHER + 'missing.ics', '/unrelated/n.ics', SOURCE.replace('n.ics', '%6e.ics')]) conflict({ from })
  conflict({ collection: OTHER })
  conflict({ collection: '/unknown/' })
  conflict({ create: true })
  conflict({ href: A })
  conflict({ uid: 'other' })
  conflict({ data: ics('other', 'Wrong') })
  conflict({ data: ics('n', 'Ambiguous').replace('UID:n', 'UID:different\r\nUID:n') })
  conflict({ data: ics('n', 'First').replace('END:VCALENDAR', ics('other', 'Second')) })
  s.upsertObjects('calendar', COL, [{ verified: true, href: TARGET, etag: 'remote', uid: 'else', data: ics('else', 'Existing') }])
  conflict({})
  s.removeObjects('calendar', [TARGET])
  s.upsertObjects('calendar', COL, [{ verified: true, href: A, etag: 't1', uid: 'n', data: ics('n', 'Other file') }])
  conflict({})
  s.removeObjects('calendar', [A])
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: '', uid: 'n', data: ics('n', 'Missing revision') }])
  conflict({ moveSource: { calendar: OTHER, etag: '' } })
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('other', 'Different') }])
  conflict({})
})

test('an error while enqueuing the source removal rolls the destination and original back together', (t) => {
  const s = sourceCopy(tmp())
  t.after(() => s.close())
  const failingStore = { ...s, enqueue(op) {
    if (op.kind === 'dav-delete') throw new Error('test interruption')
    return s.enqueue(op)
  } }
  assert.throws(() => queueSave(failingStore, moveRequest()), /test interruption/)
  assert.deepEqual(s.pending(), [])
  assert.deepEqual(shown(s), [SOURCE])
  assert.deepEqual(s.davObjects('calendar', COL), [])
})

test('empty revision is accepted only for the matching unconfirmed creation and legacy requests stay unpaired', (t) => {
  const s = sourceCopy(tmp())
  t.after(() => s.close())
  const { moveSource, ...legacy } = moveRequest()
  assert.equal(queueSave(s, legacy).sourceQueued, undefined)
  assert.equal(s.pending().length, 1)
  assert.deepEqual(shown(s), [SOURCE])
  const next = moveRequest({ from: TARGET, draftRevision: digest(legacy.data), collection: THIRD, moveSource: { calendar: COL, etag: '' } })
  assert.ok(queueSave(s, { ...next, moveSource: { calendar: COL, etag: 'h1' } }).conflict)
  assert.equal(s.pending().length, 1)
  assert.equal(queueSave(s, next).sourceQueued, true)
  assert.equal(s.pending().length, 3)
  assert.deepEqual(shown(s), [SOURCE])
})

function chainedMove(dir, removeIntermediate = true) {
  const s = openStore(dir)
  s.setCollections('calendar', [COL, OTHER, THIRD].map((href) => ({ href, name: 'List' })))
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  for (const [source, from, collection] of [[OTHER, SOURCE, COL], [COL, TARGET, THIRD]]) {
    queueSave(s, { kind: 'calendar', collection, uid: 'n', data: ics('n', 'Moved'), from })
    if (removeIntermediate || from !== TARGET) queueRemove(s, { kind: 'calendar', collection: source, uid: 'n', href: from, draftRevision: digest(ics('n', 'Moved')), moved: true })
  }
  return s
}

function reviseFinal(s, title) {
  const draft = s.pending().find((o) => o.payload.href === FINAL && o.kind === 'dav-put')
  return queueSave(s, { kind: 'calendar', collection: THIRD, href: FINAL, uid: 'n', draftRevision: digest(draft.payload.data), data: ics('n', title) })
}

test('a refused intermediate move retains the last revision after reopening without creating a second event', async (t) => {
  const dir = tmp()
  let s = chainedMove(dir)
  t.after(() => s.close())
  reviseFinal(s, 'First revision')
  reviseFinal(s, 'Last revision')
  s.close()
  s = openStore(dir)
  const d = origin()
  const restore = failing(d, 'PUT', TARGET, status(403))
  await flush(s, d)
  assert.deepEqual([...d.files.keys()], [SOURCE])
  assert.equal(d.calls.length, 0)
  assert.deepEqual(shown(s), [SOURCE])
  assert.deepEqual(s.davObjects('calendar', COL), [])
  assert.deepEqual(s.pending(), [])
  assert.equal(s.failedOps().length, 4)
  const kept = s.failedOps().find((op) => op.kind === 'dav-put' && op.payload.href === FINAL)
  assert.equal(kept.payload.unsaved, true)
  assert.equal(kept.payload.data, ics('n', 'Last revision'))
  s.close()
  s = openStore(dir)
  restore()
  assert.deepEqual(await flush(s, d), { done: 0, failed: 0 })
  assert.deepEqual([...d.files.keys()], [SOURCE])
  const overlay = eventOverlay(s, { calendar: THIRD, start: '2024-03-01', end: '2024-03-03' })
  assert.deepEqual(overlay([]).events.map((event) => event.summary), ['Last revision'])
  assert.deepEqual(moveAgain(s, THIRD), { success: true, queued: true })
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.deepEqual([...d.files.keys()], [FINAL])
  assert.equal(d.files.get(FINAL).data, ics('n', 'Moved again'))
  assert.equal(eventOverlay(s, { calendar: THIRD }), null)
})

test('saving the held edit explicitly retries from the verified original and dismissal leaves it on the server', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin()
  const restore = failing(d, 'PUT', TARGET, status(403))
  reviseFinal(s, 'Retained')
  await flush(s, d)
  restore()
  const retry = calendarUpdate(s, FINAL, () => assert.fail())?.retry
  assert.ok(retry)
  assert.equal(retry.href, SOURCE)
  assert.equal(retry.etag, 'h1')
  const data = ics('n', 'Explicit retry')
  const edit = { collection: THIRD, href: FINAL, uid: 'n', data }
  for (const seen of [null, '', 'W/"h1"', '"different"']) {
    assert.deepEqual(retryCalendarMove(s, retry, edit, seen), { conflict: CHANGED })
    assert.deepEqual(s.pending(), [])
  }
  assert.deepEqual(retryCalendarMove(s, retry, { ...edit, uid: 'other' }, '"h1"'), { conflict: CHANGED })
  assert.deepEqual(retryCalendarMove(s, retry, { ...edit, collection: COL }, '"h1"'), { conflict: CHANGED })
  assert.equal(retryCalendarMove(s, retry, edit, '"h1"').queued, true)
  assert.deepEqual(retryCalendarMove(s, retry, edit, '"h1"'), { conflict: CHANGED })
  assert.equal(s.pending().length, 2)
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.deepEqual([...d.files.keys()], [FINAL])
  assert.equal(d.files.get(FINAL).data, data)
  assert.deepEqual(d.calls.find(([method]) => method === 'DELETE'), ['DELETE', SOURCE, '"h1"'])
  assert.equal(eventOverlay(s, { calendar: THIRD }), null)
  s.dismissFailed()
  assert.equal(s.davObjects('calendar', THIRD)[0].data, data)
  assert.deepEqual([...d.files.keys()], [FINAL])
})

test('a later change to the original prevents a retry delete even after the initial verification', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin()
  const restore = failing(d, 'PUT', TARGET, status(403))
  await flush(s, d)
  restore()
  const retry = calendarUpdate(s, FINAL, () => assert.fail())?.retry
  assert.ok(retry)
  const edit = { collection: THIRD, href: FINAL, uid: 'n', data: ics('n', 'Explicit retry') }
  assert.equal(retryCalendarMove(s, retry, edit, '"h1"').queued, true)
  d.files.set(SOURCE, { data: ics('n', 'Changed externally'), etag: 'h2' })
  assert.deepEqual(await flush(s, d), { done: 1, failed: 1 })
  assert.equal(d.files.get(SOURCE).etag, 'h2')
  assert.equal(d.files.get(FINAL).data, edit.data)
})

test('a renamed intermediate move refused at both names still permits a verified retry after restart', async (t) => {
  const dir = tmp()
  let s = openStore(dir)
  t.after(() => s.close())
  const uid = 'a/b'
  const [first, fallback] = uidHrefs(COL, uid, '.ics')
  const [final] = uidHrefs(THIRD, uid, '.ics')
  const data = ics(uid, 'Renamed')
  s.setCollections('calendar', [COL, OTHER, THIRD].map((href) => ({ href, name: 'List' })))
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid, data }])
  for (const [source, from, collection] of [[OTHER, SOURCE, COL], [COL, first, THIRD]]) {
    queueSave(s, { kind: 'calendar', collection, uid, data, from })
    queueRemove(s, { kind: 'calendar', collection: source, uid, href: from, draftRevision: digest(data), moved: true })
  }
  const d = origin({ [SOURCE]: { etag: 'h1', data } })
  const restore = failing(d, 'PUT', first, status(403))
  const restoreFallback = failing(d, 'PUT', fallback, status(403))
  assert.deepEqual(await flush(s, d), { done: 0, failed: 4 })
  restoreFallback()
  restore()
  assert.deepEqual([...d.files.keys()], [SOURCE])
  s.close()
  s = openStore(dir)
  const retry = calendarUpdate(s, final, () => assert.fail())?.retry
  assert.ok(retry)
  const edit = { collection: THIRD, href: final, uid, data: ics(uid, 'Retried') }
  assert.equal(retryCalendarMove(s, retry, edit, '"h1"').queued, true)
  assert.deepEqual(await flush(s, d), { done: 2, failed: 0 })
  assert.deepEqual([...d.files.keys()], [final])
  assert.equal(d.files.get(final).data, edit.data)
})

test('a refused explicit retry keeps the original and the updated recovery text', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin()
  failing(d, 'PUT', TARGET, status(403))
  await flush(s, d)
  const retry = calendarUpdate(s, FINAL, () => assert.fail()).retry
  const edit = { collection: THIRD, href: FINAL, uid: 'n', data: ics('n', 'Updated recovery') }
  assert.equal(retryCalendarMove(s, retry, edit, '"h1"').queued, true)
  failing(d, 'PUT', FINAL, status(403))
  assert.deepEqual(await flush(s, d), { done: 0, failed: 2 })
  assert.deepEqual([...d.files.keys()], [SOURCE])
  assert.deepEqual(shown(s), [SOURCE])
  assert.equal(s.failedOps().filter((o) => o.payload.unsaved).length, 1)
  assert.equal(s.failedOps().find((o) => o.payload.unsaved).payload.data, edit.data)
  assert.ok(calendarUpdate(s, FINAL, () => assert.fail())?.retry)
})

test('dismissal or a changed local original during verification prevents orphaned recovery writes', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin()
  failing(d, 'PUT', TARGET, status(403))
  await flush(s, d)
  const retry = calendarUpdate(s, FINAL, () => assert.fail()).retry
  const edit = { collection: THIRD, href: FINAL, uid: 'n', data: ics('n', 'New draft') }
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h2', uid: 'n', data: ics('n', 'New') }])
  assert.deepEqual(retryCalendarMove(s, retry, edit, '"h1"'), { conflict: CHANGED })
  assert.deepEqual(calendarUpdate(s, FINAL, () => assert.fail()), { conflict: CHANGED })
  s.dismissFailed()
  assert.deepEqual(retryCalendarMove(s, retry, edit, '"h1"'), { conflict: CHANGED })
  assert.deepEqual(s.pending(), [])
})

for (const count of [3, 4]) {
  test('five inconclusive checks never release a delete or the final upload after reopening with ' + count + ' operations', async (t) => {
    const dir = tmp()
    let s = chainedMove(dir, count === 4)
    t.after(() => s.close())
    reviseFinal(s, 'Latest')
    s.close()
    s = openStore(dir)
    assert.equal(s.pending().length, count)
    const d = origin({ [TARGET]: { data: ics('n', 'Unverified'), etag: 'x9' } })
    failing(d, 'GET', TARGET, status(500))
    failing(d, 'PUT', FINAL, status(403))
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(await flush(s, d), { done: 0, failed: 0 })
      assert.equal(s.pending().length, count)
      assert.equal(d.files.has(SOURCE), true)
    }
    assert.deepEqual(await flush(s, d), { done: 0, failed: count })
    assert.equal(d.files.size, 2)
    assert.equal(d.files.get(SOURCE).etag, 'h1')
    assert.equal(d.files.get(TARGET).etag, 'x9')
    assert.equal(d.calls.some(([method]) => method === 'DELETE'), false)
    assert.deepEqual(shown(s), [SOURCE])
    assert.deepEqual(s.davObjects('calendar', COL), [])
    assert.equal(s.failedOps().find((op) => op.payload.unsaved).payload.data, ics('n', 'Latest'))
  })
}

test('an unrelated resource at the first destination never releases a chained create', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin({ [TARGET]: { data: ics('n', 'Concurrent'), etag: 'else' } })
  await flush(s, d)
  assert.equal(d.files.has(FINAL), false)
  assert.equal(d.files.has(SOURCE), true)
  assert.equal(d.files.get(TARGET).data, ics('n', 'Concurrent'))
})

test('a held first move keeps the revised destination pending and replay resumes after a restart', async (t) => {
  const dir = tmp()
  let s = chainedMove(dir)
  t.after(() => s.close())
  const d = origin({ [TARGET]: { data: ics('n', 'Moved'), etag: 'x1' } })
  const restore = failing(d, 'GET', TARGET, status(500))
  assert.deepEqual(await flush(s, d), { done: 0, failed: 0 })
  assert.equal(s.pending().length, 4)
  assert.equal(d.files.has(FINAL), false)
  assert.deepEqual(shown(s), [SOURCE])
  reviseFinal(s, 'Revised while waiting')
  s.close()
  s = openStore(dir)
  restore()
  assert.deepEqual(await flush(s, d), { done: 4, failed: 0 })
  assert.deepEqual([...d.files.keys()], [FINAL])
  assert.equal(d.files.get(FINAL).data, ics('n', 'Revised while waiting'))
})

test('failure of the final move restores the confirmed intermediate event', async (t) => {
  const s = chainedMove(tmp())
  t.after(() => s.close())
  const d = origin()
  failing(d, 'PUT', FINAL, status(403))
  assert.deepEqual(await flush(s, d), { done: 2, failed: 2 })
  assert.deepEqual([...d.files.keys()], [TARGET])
  assert.equal(s.davObjects('calendar', COL).some((o) => o.href === TARGET), true)
})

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
    queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, draftRevision: digest(ics('n', 'Moved')), data: ics('n', 'Moved on') })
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
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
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
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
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
  s.upsertObjects('calendar', OTHER, [{ verified: true, href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  s.upsertObjects('calendar', COL, [{ verified: true, href: TARGET, etag: 'x1', uid: 'n', data: ics('n', 'Theirs') }])
  queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, seen: 'x1', data: ics('n', 'Edited') })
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
  const edit = () => queueSave(s, { kind: 'calendar', collection: COL, uid: 'n', href: TARGET, draftRevision: digest(ics('n', 'Moved')), data: ics('n', 'Moved on') })
  edit()
  assert.equal(s.pending()[0].payload.from, SOURCE)
  supersedeMoves(s, SOURCE)
  edit()
  assert.equal(s.pending().find((o) => o.kind === 'dav-put').payload.superseded, true)
  s.close()
})

test('an old calendar delete without validator provenance is retained as failed without a provider request', async () => {
  const s = seeded()
  s.enqueue({ kind: 'dav-delete', folder: COL, uid: 0, payload: { type: 'calendar', href: A, etag: 'e1' } })
  const dav = server()
  assert.deepEqual(await flush(s, dav), { done: 0, failed: 1 })
  assert.deepEqual(dav.calls, [])
  assert.match(s.failedOps()[0].error, /verified/)
  assert.equal(s.davObjects('calendar', COL)[0].href, A)
  s.close()
})

test('a weak calendar PUT followed by a weak GET cannot authorize the queued deletion', async () => {
  const s = seeded()
  const data = ics('n', 'Local')
  put(s, N, data, { create: true })
  del(s, N)
  const calls = []
  const dav = {
    async request(method, href) {
      calls.push([method, href])
      return { headers: { etag: 'W/"weak"' }, body: data }
    },
  }
  assert.deepEqual(await flush(s, dav), { done: 1, failed: 1 })
  assert.deepEqual(calls, [['PUT', N], ['GET', N], ['GET', N]])
  assert.match(s.failedOps()[0].error, /verified/)
  s.close()
})

test('an unverified copy cannot queue a move or a removal even when a stripped revision matches', () => {
  const s = seeded()
  s.setCollections('calendar', [{ href: COL, name: 'Work' }, { href: OTHER, name: 'Home' }])
  s.upsertObjects('calendar', OTHER, [{ href: SOURCE, etag: 'h1', uid: 'n', data: ics('n', 'Moving') }])
  const request = { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, seen: 'h1' }
  assert.match(queueRemove(s, request).conflict, /verified/)
  assert.equal(queueSave(s, { ...request, collection: COL, href: undefined, data: ics('n', 'Moved'), from: SOURCE, moveSource: { calendar: OTHER, etag: 'h1' } }).conflict, CHANGED)
  assert.deepEqual(s.pending(), [])
  assert.deepEqual(shown(s), [SOURCE])
  s.close()
})

test('calendar replay retains unverified legacy edits and still sends an old draft as create only', async () => {
  const s = seeded()
  s.enqueue({ kind: 'dav-put', folder: COL, uid: 0, payload: { type: 'calendar', href: A, uid: 'a', data: ics('a', 'Unsynced'), etag: 'e1' } })
  s.enqueue({ kind: 'dav-put', folder: COL, uid: 0, payload: { type: 'calendar', href: N, uid: 'n', data: ics('n', 'Local'), etag: '', create: true } })
  const dav = server()
  assert.deepEqual(await flush(s, dav), { done: 1, failed: 1 })
  assert.deepEqual(dav.calls.map((c) => [c.method, c.urlPath, c.headers['If-None-Match']]), [['PUT', N, '*']])
  assert.equal(s.failedOps()[0].payload.data, ics('a', 'Unsynced'))
  s.close()
})

test('a pending series edit binds update, move and delete to the displayed local contents at an unchanged provider revision', (t) => {
  const initial = ics('n', 'Moving')
  const revised = initial.replace('SUMMARY:', 'RRULE:FREQ=DAILY;COUNT=4\r\nEXDATE:20240302T100000Z\r\nSUMMARY:')
  for (const action of ['put', 'move', 'delete']) {
    const s = sourceCopy(tmp())
    t.after(() => s.close())
    const source = { kind: 'calendar', collection: OTHER, uid: 'n', href: SOURCE, seen: 'h1' }
    assert.equal(queueSave(s, { ...source, data: revised }).queued, true)
    const before = s.pending()
    const save = () => ({ success: true, queued: true })
    assert.deepEqual(calendarUpdate(s, SOURCE, save, undefined, undefined, { draftRevision: digest(initial) }), { conflict: CHANGED })
    assert.equal(calendarUpdate(s, SOURCE, save, undefined, undefined, { draftRevision: digest(revised) }).queued, true)
    const apply = (original) => {
      const draftRevision = digest(original)
      if (action === 'delete') return queueRemove(s, { ...source, draftRevision })
      if (action === 'move') return queueSave(s, moveRequest({ draftRevision }))
      return queueSave(s, { ...source, data: revised.replace('Moving', 'Renamed'), draftRevision })
    }
    for (const stale of [undefined, initial]) {
      assert.deepEqual(apply(stale), { conflict: CHANGED })
      assert.deepEqual(s.pending(), before)
      assert.equal(s.davObjects('calendar', OTHER)[0].data, revised)
    }
    assert.equal(apply(revised).queued, true)
    if (action === 'put') assert.match(s.pending()[0].payload.data, /EXDATE/)
  }
})

test('a second move rejects a missing or stale destination draft even while the server revision is empty', (t) => {
  const s = sourceCopy(tmp())
  t.after(() => s.close())
  assert.equal(queueSave(s, moveRequest()).sourceQueued, true)
  const before = s.pending()
  const next = (original) => queueSave(s, moveRequest({ from: TARGET, collection: THIRD, draftRevision: digest(original), moveSource: { calendar: COL, etag: '' } }))
  for (const stale of [undefined, ics('n', 'Older')]) {
    assert.equal(next(stale).conflict, CHANGED)
    assert.deepEqual(s.pending(), before)
  }
  assert.equal(next(ics('n', 'New draft')).sourceQueued, true)
})
