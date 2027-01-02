import { createHash } from 'node:crypto'
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const digest = (data) => data === undefined ? undefined : createHash('sha256').update(data).digest('hex')

const TOKEN = 'offdav-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offdav-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { openStore } = await import('./lib/offline/store.js')
const { syncDav } = await import('./lib/offline/davSync.js')

const EMAIL = 'tester@example.test'
const H = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
let server, base

const ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTART:20240301T100000Z\r\nDTEND:20240301T110000Z\r\nSUMMARY:Planning\r\nEND:VEVENT\r\nEND:VCALENDAR'
const VCF = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:p\r\nFN:Max Beispiel\r\nEMAIL:max@example.test\r\nEND:VCARD'

function seed() {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  store.setCollections('calendar', [{ href: '/dav/cal/work/', name: 'Work' }])
  store.upsertObjects('calendar', '/dav/cal/work/', [{ verified: true, href: '/dav/cal/work/a.ics', etag: 'e1', uid: 'a', data: ICS }])
  store.setCollections('card', [{ href: '/dav/card/main/', name: 'Contacts' }])
  store.upsertObjects('card', '/dav/card/main/', [{ href: '/dav/card/main/p.vcf', etag: 'v1', uid: 'p', data: VCF }])
  store.close()
}

const get = async (p) => { const r = await fetch(`${base}${p}`, { headers: H }); return { status: r.status, body: await r.json().catch(() => null) } }

before(async () => {
  state.accounts = [{ id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', davUrl: 'http://127.0.0.1:1/dav/' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable CalDAV or CardDAV server is the error it was', async () => {
  const cal = await get('/api/calendar/calendars')
  assert.equal(cal.status, 502)
  assert.equal(cal.body.code, 'dav_unreachable')
  const quiet = await get('/api/calendar/calendars?background=1')
  assert.equal(quiet.status, 200)
  assert.deepEqual(quiet.body, { failed: true })
  assert.equal((await get('/api/contacts?book=%2Fdav%2Fcard%2Fmain%2F')).status, 502)
})

test('a copy that was listed and holds no address book, calendar or task list answers with none, not with an error', async () => {
  const lists = [['/api/contacts/calendars', 'addressBooks'], ['/api/calendar/calendars', 'calendars'], ['/api/tasks/lists', 'lists']]
  openStore(path.join(DATA_DIR, 'offline', 'acct-test')).close()
  for (const [url] of lists) assert.equal((await get(url)).status, 502, url)
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  await syncDav({ acct: state.accounts[0], store, dav: { resolveBase: async () => ({ basePath: '/dav/' }), request: async () => ({ body: '<d:multistatus xmlns:d="DAV:"/>' }) } })
  store.close()
  for (const [url, field] of lists) {
    const out = await get(url)
    assert.equal(out.status, 200, url)
    assert.deepEqual(out.body, { configured: true, [field]: [], offline: true })
  }
})

test('with a copy and an unreachable server calendars, events, address books and contacts come from the copy', async () => {
  seed()
  const cals = await get('/api/calendar/calendars')
  assert.equal(cals.status, 200)
  assert.equal(cals.body.offline, true)
  assert.deepEqual(cals.body.calendars.map((c) => c.href), ['/dav/cal/work/'])
  const ev = await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/work/')}&start=2024-02-01&end=2024-04-01`)
  assert.equal(ev.status, 200)
  assert.equal(ev.body.offline, true)
  assert.deepEqual(ev.body.events.map((e) => e.summary), ['Planning'])
  const books = await get('/api/contacts/calendars')
  assert.equal(books.status, 200)
  assert.deepEqual(books.body.addressBooks.map((b) => b.href), ['/dav/card/main/'])
  const people = await get(`/api/contacts?book=${encodeURIComponent('/dav/card/main/')}&q=max`)
  assert.equal(people.status, 200)
  assert.equal(people.body.offline, true)
  assert.deepEqual(people.body.contacts.map((c) => c.name), ['Max Beispiel'])
  assert.equal((await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/nope/')}&start=2024-02-01&end=2024-04-01`)).status, 502)
})

const send = (method, p, body) => fetch(`${base}${p}`, { method, headers: { ...H, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
const peek = (fn) => {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  try { return fn(store) } finally { store.close() }
}
const NEW_ICS = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:new-1\r\nDTSTART:20240305T100000Z\r\nDTEND:20240305T110000Z\r\nSUMMARY:Created offline\r\nEND:VEVENT\r\nEND:VCALENDAR'

test('offline, a new or changed event is stored in the copy and queued; a delete removes it and is queued', async () => {
  const created = await send('PUT', '/api/calendar/event', { calendar: '/dav/cal/work/', ics: NEW_ICS })
  assert.equal(created.status, 200)
  assert.deepEqual(await created.json(), { success: true, uid: 'new-1', etag: '', queued: true })
  const ev = await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/work/')}&start=2024-03-01&end=2024-03-31`)
  assert.deepEqual(ev.body.events.map((e) => e.summary).sort(), ['Created offline', 'Planning'])

  const edited = await send('PUT', '/api/calendar/event', { calendar: '/dav/cal/work/', href: '/dav/cal/work/a.ics', etag: 'e1', ics: ICS.replace('Planning', 'Planning moved') })
  assert.equal((await edited.json()).queued, true)
  const ops = peek((s) => s.pending().filter((o) => o.kind === 'dav-put').map((o) => [o.payload.href, o.payload.etag]))
  assert.deepEqual(ops, [['/dav/cal/work/new-1.ics', ''], ['/dav/cal/work/a.ics', 'e1']])

  const stale = await send('DELETE', `/api/calendar/event?calendar=${encodeURIComponent('/dav/cal/work/')}&uid=a&etag=e1&href=${encodeURIComponent('/dav/cal/work/a.ics')}`)
  assert.equal(stale.status, 409)
  const del = await send('DELETE', `/api/calendar/event?calendar=${encodeURIComponent('/dav/cal/work/')}&uid=a&etag=e1&href=${encodeURIComponent('/dav/cal/work/a.ics')}`, { draftRevision: digest(ICS.replace('Planning', 'Planning moved')) })
  assert.equal((await del.json()).queued, true)
  assert.deepEqual((await get(`/api/calendar/events?calendar=${encodeURIComponent('/dav/cal/work/')}&start=2024-03-01&end=2024-03-31`)).body.events.map((e) => e.summary), ['Created offline'])
})

test('offline, a contact is created, changed and deleted in the copy and queued', async () => {
  const book = '/dav/card/main/'
  const created = await send('PUT', '/api/contact', { book, vcf: 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:c-9\r\nFN:Zoë Neu\r\nEMAIL:zoe@example.test\r\nEND:VCARD' })
  assert.equal(created.status, 200)
  assert.equal((await created.json()).queued, true)
  assert.deepEqual((await get(`/api/contacts?book=${encodeURIComponent(book)}`)).body.contacts.map((c) => c.name), ['Max Beispiel', 'Zoë Neu'])
  const del = await send('DELETE', `/api/contact?book=${encodeURIComponent(book)}&uid=p&href=${encodeURIComponent('/dav/card/main/p.vcf')}`)
  assert.equal((await del.json()).queued, true)
  assert.deepEqual((await get(`/api/contacts?book=${encodeURIComponent(book)}`)).body.contacts.map((c) => c.name), ['Zoë Neu'])
  assert.deepEqual(peek((s) => s.pending().filter((o) => o.kind.startsWith('dav')).slice(-2).map((o) => o.kind)), ['dav-put', 'dav-delete'])
})

test('a collection that is not in the copy, a bad card and a missing object are not queued', async () => {
  const before = peek((s) => s.pending().length)
  assert.equal((await send('PUT', '/api/calendar/event', { calendar: '/dav/cal/none/', ics: NEW_ICS })).status, 502)
  assert.equal((await send('PUT', '/api/contact', { book: '/dav/card/main/', vcf: 'not a card' })).status, 400)
  assert.equal((await send('DELETE', `/api/contact?book=${encodeURIComponent('/dav/card/main/')}&uid=zz&href=${encodeURIComponent('/dav/card/main/zz.vcf')}`)).status, 502)
  assert.equal(peek((s) => s.pending().length), before)
})

test('offline, create never replaces an event that is in the copy or already queued', async () => {
  const calendar = '/dav/cal/work/'
  const ics = NEW_ICS.replace('UID:new-1', 'UID:mail-9')
  const create = (uid, data) => send('PUT', '/api/calendar/event', { calendar, ics: data, uid, create: true })
  peek((s) => s.upsertObjects('calendar', calendar, [{ verified: true, href: '/dav/cal/work/kept.ics', etag: 'k1', uid: 'kept', data: ICS.replace('UID:a', 'UID:kept') }]))
  const before = peek((s) => s.pending().length)
  const stored = await create('kept', ICS.replace('UID:a', 'UID:kept'))
  assert.equal(stored.status, 409)
  assert.equal((await stored.json()).error, 'This event is already in your calendar.')
  assert.equal(peek((s) => s.pending().length), before)
  assert.equal((await create('mail-9', ics)).status, 200)
  assert.equal((await create('mail-9', ics.replace('Created offline', 'Replaced'))).status, 409)
  const queued = peek((s) => s.pending().filter((o) => o.payload.href === '/dav/cal/work/mail-9.ics').map((o) => [o.payload.etag, o.payload.create, o.payload.data.includes('Replaced')]))
  assert.deepEqual(queued, [['', true, false]])
})

test('offline, an event added and deleted again can be added again', async () => {
  const calendar = '/dav/cal/work/'
  const href = '/dav/cal/work/mail-10.ics'
  const create = () => send('PUT', '/api/calendar/event', { calendar, ics: NEW_ICS.replace('UID:new-1', 'UID:mail-10'), uid: 'mail-10', create: true })
  assert.equal((await create()).status, 200)
  const del = await send('DELETE', `/api/calendar/event?calendar=${encodeURIComponent(calendar)}&uid=mail-10&href=${encodeURIComponent(href)}`, { draftRevision: digest(NEW_ICS.replace('UID:new-1', 'UID:mail-10')) })
  assert.equal((await del.json()).queued, true)
  assert.equal((await create()).status, 200)
})

test('offline, a move to another calendar is queued as a move', async () => {
  const moved = NEW_ICS.replace('UID:new-1', 'UID:mail-11')
  const res = await send('PUT', '/api/calendar/event', { calendar: '/dav/cal/work/', ics: moved, uid: 'mail-11', from: '/dav/cal/other/mail-11.ics' })
  assert.equal(res.status, 200)
  assert.deepEqual(peek((s) => s.pending().filter((o) => o.payload.uid === 'mail-11').map((o) => [o.payload.create, o.payload.from])), [[true, '/dav/cal/other/mail-11.ics']])
})

test('the delete of a move waits for the create in the target, also when it arrives with the server reachable', async () => {
  const work = '/dav/cal/work/'
  const other = '/dav/cal/other/'
  const href = `${other}mail-12.ics`
  peek((s) => {
    s.setCollections('calendar', [{ href: work, name: 'Work' }, { href: other, name: 'Other' }])
    s.upsertObjects('calendar', other, [{ verified: true, href, etag: 'o1', uid: 'mail-12', data: NEW_ICS.replace('UID:new-1', 'UID:mail-12') }])
  })
  await send('PUT', '/api/calendar/event', { calendar: work, ics: NEW_ICS.replace('UID:new-1', 'UID:mail-12'), uid: 'mail-12', from: href })
  const remove = () => send('DELETE', `/api/calendar/event?calendar=${encodeURIComponent(other)}&uid=mail-12&href=${encodeURIComponent(href)}&etag=o1&moved=1`)
  const methods = []
  const dav = http.createServer((req, res) => { methods.push(req.method); res.statusCode = 204; res.end() })
  await new Promise((r) => dav.listen(0, '127.0.0.1', r))
  const down = state.accounts[0].davUrl
  state.accounts[0].davUrl = `http://127.0.0.1:${dav.address().port}/dav/`
  try {
    assert.deepEqual(await (await remove()).json(), { success: true, queued: true })
    const put = peek((s) => s.pending().find((o) => o.payload.from === href))
    peek((s) => s.failOp(put.id, 'refused'))
    assert.deepEqual(await (await remove()).json(), { success: true, queued: true })
    peek((s) => s.failOp(s.pending().find((o) => o.payload.href === href).id, 'kept'))
    const refused = await remove()
    assert.equal(refused.status, 409)
    assert.match((await refused.json()).error, /kept where it was/)
    assert.deepEqual(methods, [])
  } finally {
    state.accounts[0].davUrl = down
    await new Promise((r) => dav.close(r))
  }
})

test('a move that succeeds with the server reachable deletes the source although an earlier move of it was refused', async () => {
  const work = '/dav/cal/work/'
  const other = '/dav/cal/other/'
  const third = '/dav/cal/third/'
  const href = `${other}mail-13.ics`
  const ics = NEW_ICS.replace('UID:new-1', 'UID:mail-13')
  peek((s) => s.upsertObjects('calendar', other, [{ verified: true, href, etag: 'o1', uid: 'mail-13', data: ics }]))
  await send('PUT', '/api/calendar/event', { calendar: work, ics, uid: 'mail-13', from: href })
  peek((s) => s.failOp(s.pending().find((o) => o.payload.from === href).id, 'refused'))
  const methods = []
  const dav = http.createServer((req, res) => { methods.push([req.method, req.url]); res.statusCode = 204; res.end() })
  await new Promise((r) => dav.listen(0, '127.0.0.1', r))
  const down = state.accounts[0].davUrl
  state.accounts[0].davUrl = `http://127.0.0.1:${dav.address().port}/dav/`
  try {
    assert.equal((await send('PUT', '/api/calendar/event', { calendar: third, ics, uid: 'mail-13', from: href })).status, 200)
    const removed = await send('DELETE', `/api/calendar/event?calendar=${encodeURIComponent(other)}&uid=mail-13&href=${encodeURIComponent(href)}&etag=o1&moved=1`)
    assert.deepEqual([removed.status, await removed.json()], [200, { success: true }])
    assert.deepEqual(methods.map((m) => m[0]), ['PUT', 'DELETE'])
    assert.equal(peek((s) => s.pending().filter((o) => o.payload.href === href).length), 0)
  } finally {
    state.accounts[0].davUrl = down
    await new Promise((r) => dav.close(r))
  }
})

test('calendar removal with a stale local validator or an unverified legacy copy leaves the event and outbox intact', async () => {
  const calendar = '/dav/cal/work/'
  const href = calendar + 'legacy.ics'
  peek((s) => s.upsertObjects('calendar', calendar, [{ href, uid: 'legacy', etag: 'old', data: ICS.replace('UID:a', 'UID:legacy'), verified: false }]))
  const before = peek((s) => s.pending())
  for (const tag of ['old', '']) {
    const result = await send('DELETE', '/api/calendar/event?calendar=' + encodeURIComponent(calendar) + '&uid=legacy&href=' + encodeURIComponent(href) + '&etag=' + tag)
    assert.equal(result.status, 409)
    assert.match((await result.json()).error, /verified/)
  }
  assert.equal(peek((s) => s.davObjects('calendar', calendar).find((o) => o.href === href).etag), 'old')
  assert.deepEqual(peek((s) => s.pending()), before)
})

test('offline event updates require the displayed revision after a sync and allow local drafts', async () => {
  const calendar = '/dav/cal/work/'
  const href = calendar + 'latest.ics'
  const ics = ICS.replace('UID:a', 'UID:latest')
  peek((s) => s.upsertObjects('calendar', calendar, [{ href, uid: 'latest', etag: 'r2', data: ics, verified: true }]))
  const before = peek((s) => s.pending())
  for (const etag of ['r1', '', undefined]) {
    const response = await send('PUT', '/api/calendar/event', { calendar, href, ics: ics.replace('Planning', 'Stale'), etag })
    assert.equal(response.status, 409)
  }
  assert.deepEqual(peek((s) => s.pending()), before)
  const data = NEW_ICS.replace('UID:new-1', 'UID:draft')
  assert.equal((await send('PUT', '/api/calendar/event', { calendar, uid: 'draft', ics: data, create: true })).status, 200)
  const draft = calendar + 'draft.ics'
  for (const draftRevision of [undefined, data + 'stale']) {
    const rejected = await send('PUT', '/api/calendar/event', { calendar, href: draft, uid: 'draft', draftRevision: digest(draftRevision), ics: data, etag: '' })
    assert.equal(rejected.status, 409)
  }
  const edit = await send('PUT', '/api/calendar/event', { calendar, href: draft, uid: 'draft', draftRevision: digest(data), ics: data.replace('Created offline', 'Updated locally'), etag: '' })
  assert.equal((await edit.json()).queued, true)
  assert.equal(peek((s) => s.pending().find((o) => o.payload.href === draft).payload.create), true)
})

test('two offline clients must show the exact pending revision before editing or deleting the same resource', async () => {
  const calendar = '/dav/cal/work/'
  const href = calendar + 'series.ics'
  const original = ICS.replace('UID:a', 'UID:series')
  const latest = original.replace('SUMMARY:', 'RRULE:FREQ=DAILY;COUNT=4\r\nEXDATE:20240306T100000Z\r\nSUMMARY:')
  peek((s) => s.upsertObjects('calendar', calendar, [{ href, verified: true, uid: 'series', etag: 'r1', data: original }]))
  const save = (original, ics) => send('PUT', '/api/calendar/event', { calendar, href, uid: 'series', etag: 'r1', ics, draftRevision: digest(original) })
  const remove = (original) => send('DELETE', '/api/calendar/event?calendar=' + encodeURIComponent(calendar) + '&uid=series&href=' + encodeURIComponent(href) + '&etag=r1', { draftRevision: digest(original) })
  assert.equal((await save(undefined, latest)).status, 200)
  const before = peek((s) => s.pending())
  for (const obsolete of [original, undefined]) {
    assert.equal((await save(obsolete, original)).status, 409)
    assert.equal((await remove(obsolete)).status, 409)
    assert.deepEqual(peek((s) => s.pending()), before)
  }
  const fresh = latest.replace('Planning', 'Revised')
  assert.equal((await save(latest, fresh)).status, 200)
  assert.equal((await remove(latest)).status, 409)
  assert.equal((await remove(fresh)).status, 200)
})

test('a calendar attachment over half the JSON limit is still editable once, without resending the displayed contents', async () => {
  const calendar = '/dav/cal/work/'
  const uid = 'with-attachment'
  const href = calendar + uid + '.ics'
  const attachment = 'A'.repeat(600 * 1024)
  const data = NEW_ICS.replace('UID:new-1', 'UID:' + uid).replace('END:VEVENT', 'ATTACH;VALUE=BINARY;ENCODING=BASE64:' + attachment + '\r\nEND:VEVENT')
  const payload = { calendar, uid, ics: data, create: true }
  assert.equal((await send('PUT', '/api/calendar/event', payload)).status, 200)
  const query = '/api/calendar/events?calendar=' + encodeURIComponent(calendar) + '&start=2024-03-01&end=2024-03-31'
  const displayed = async () => (await get(query)).body.events.find((e) => e.href === href)
  const local = await displayed()
  assert.equal(local.ics, data)
  assert.match(local.draftRevision, /^[a-f0-9]{64}$/)
  const updated = data.replace('Created offline', 'Updated locally')
  const request = { calendar, href, uid, etag: '', draftRevision: local.draftRevision, ics: updated }
  assert.ok(Buffer.byteLength(JSON.stringify(request)) < 650 * 1024)
  assert.equal((await send('PUT', '/api/calendar/event', request)).status, 200)
  const latest = await displayed()
  assert.equal(latest.ics, updated)
  assert.notEqual(latest.draftRevision, local.draftRevision)
  assert.equal((await send('PUT', '/api/calendar/event', request)).status, 409)
  assert.equal((await send('PUT', '/api/calendar/event', { ...request, ics: updated + attachment })).status, 413)
  assert.equal((await displayed()).ics, updated)
})

test('removing a published draft requires an explicit empty version and one matching conditional read', async () => {
  const calendar = '/dav/cal/work/'
  const uid = 'delivered'
  const href = calendar + uid + '.ics'
  const data = NEW_ICS.replace('UID:new-1', 'UID:' + uid)
  const draftRevision = digest(data)
  peek(s => s.upsertObjects('calendar', calendar, [{ href, uid, data, etag: 'r1', verified: true, publishedDraft: true }]))
  const query = '/api/calendar/event?' + new URLSearchParams({ calendar, href, uid })
  const before = peek(s => s.pending())
  const requests = []
  const dav = http.createServer((req, res) => {
    requests.push([req.method, req.url, req.headers['if-match']])
    res.writeHead(200, { ETag: '"r1"', 'Content-Type': 'text/calendar' })
    res.end(data)
  })
  await new Promise(resolve => dav.listen(0, '127.0.0.1', resolve))
  const down = state.accounts[0].davUrl
  state.accounts[0].davUrl = `http://127.0.0.1:${dav.address().port}/dav/`
  try {
    assert.equal((await send('DELETE', query, { draftRevision })).status, 409)
    assert.equal((await send('DELETE', query + '&etag=', { draftRevision: digest('old') })).status, 409)
    assert.deepEqual(requests, [])
    assert.deepEqual(peek(s => s.pending()), before)
    const result = await send('DELETE', query + '&etag=', { draftRevision })
    assert.deepEqual(await result.json(), { success: true, queued: true })
    assert.deepEqual(requests, [['GET', href, '"r1"']])
    const after = peek(s => s.pending())
    assert.equal(after.length, before.length + 1)
    assert.equal(after.at(-1).kind, 'dav-delete')
    assert.equal(after.at(-1).payload.etag, 'r1')
    assert.equal(after.at(-1).payload.verified, true)
  } finally {
    state.accounts[0].davUrl = down
    await new Promise(resolve => dav.close(resolve))
  }
})
