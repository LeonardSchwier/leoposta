import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openStore } from './store.js'
import { syncDav } from './davSync.js'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-dav-'))
const acct = { id: 'a1', email: 'erika@example.test' }

const ms = (items) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:card="urn:ietf:params:xml:ns:carddav">${items.join('')}</d:multistatus>`
const resp = (href, props) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop></d:propstat></d:response>`
const ics = (uid, summary) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20240301T100000Z\r\nSUMMARY:${summary}\r\nEND:VEVENT\r\nEND:VCALENDAR`
const vcf = (uid, name) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\nEND:VCARD`

function server(state) {
  const calls = []
  const dav = {
    calls,
    async resolveBase(_a, kind) { return { basePath: kind === 'calendar' ? '/dav/cal/' : '/dav/card/' } },
    async request(method, urlPath, body) {
      calls.push([method, urlPath])
      if (state.down) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
      const kind = urlPath.startsWith('/dav/cal') ? 'calendar' : 'card'
      const group = state[kind]
      if (method === 'PROPFIND' && (urlPath === '/dav/cal/' || urlPath === '/dav/card/')) {
        const rt = kind === 'calendar' ? '<d:collection/><c:calendar/>' : '<d:collection/><card:addressbook/>'
        return { body: ms([resp(urlPath, '<d:resourcetype><d:collection/></d:resourcetype>'), ...Object.entries(group).map(([href, c]) => resp(href, `<d:displayname>${c.name}</d:displayname><d:resourcetype>${rt}</d:resourcetype>`))]) }
      }
      const coll = group[urlPath]
      if (!coll) throw Object.assign(new Error('not found'), { davStatus: 404 })
      if (state.failIn === urlPath) throw Object.assign(new Error('server error'), { davStatus: 500 })
      if (method === 'PROPFIND') {
        return { body: ms([resp(urlPath, '<d:resourcetype><d:collection/></d:resourcetype>'), ...Object.entries(coll.objects).map(([name, o]) => resp(`${urlPath}${name}`, `<d:getetag>${o.listTag ?? '"' + o.etag + '"'}</d:getetag><d:resourcetype/>`))]) }
      }
      const wanted = [...body.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1])
      calls.push(['multiget', wanted])
      const tag = kind === 'calendar' ? 'c:calendar-data' : 'card:address-data'
      return { body: ms(wanted.map((h) => {
        const o = coll.objects[h.slice(urlPath.length)]
        return resp(h, `<d:getetag>${o.reportTag ?? '"' + o.etag + '"'}</d:getetag><${tag}>${o.data}</${tag}>`)
      })) }
    },
  }
  return dav
}

const world = () => ({
  calendar: { '/dav/cal/work/': { name: 'Work', objects: { 'a.ics': { etag: 'e1', data: ics('a', 'Planning') }, 'b.ics': { etag: 'e2', data: ics('b', 'Review') } } } },
  card: { '/dav/card/main/': { name: 'Contacts', objects: { 'p.vcf': { etag: 'v1', data: vcf('p', 'Erika Muster') } } } },
})

test('the first sync copies every calendar, event, address book and contact', async () => {
  const store = openStore(tmp())
  const r = await syncDav({ acct, store, dav: server(world()) })
  assert.deepEqual(r, { calendars: 1, events: 2, books: 1, contacts: 1, failed: [] })
  assert.deepEqual(store.collections('calendar').map((c) => [c.href, c.name]), [['/dav/cal/work/', 'Work']])
  assert.match(store.davObjects('calendar', '/dav/cal/work/')[0].data, /SUMMARY:Planning/)
  assert.equal(store.davObjects('calendar', '/dav/cal/work/')[0].uid, 'a')
  assert.match(store.davObjects('card', '/dav/card/main/')[0].data, /FN:Erika Muster/)
  store.close()
})

test('a second sync fetches only what changed and removes what is gone', async () => {
  const store = openStore(tmp())
  const w = world()
  await syncDav({ acct, store, dav: server(w) })
  w.calendar['/dav/cal/work/'].objects['a.ics'] = { etag: 'e9', data: ics('a', 'Planning moved') }
  delete w.calendar['/dav/cal/work/'].objects['b.ics']
  w.calendar['/dav/cal/work/'].objects['c.ics'] = { etag: 'e3', data: ics('c', 'New') }
  const dav = server(w)
  const r = await syncDav({ acct, store, dav })
  assert.equal(r.events, 2)
  assert.deepEqual(dav.calls.filter((c) => c[0] === 'multiget').map((c) => c[1].map((h) => h.split('/').pop()).sort()).filter((l) => l[0].endsWith('.ics')), [['a.ics', 'c.ics']])
  assert.deepEqual(store.davObjects('calendar', '/dav/cal/work/').map((o) => o.href.split('/').pop()), ['a.ics', 'c.ics'])
  assert.match(store.davObjects('calendar', '/dav/cal/work/')[0].data, /Planning moved/)
  store.close()
})

test('a calendar that disappears from the server disappears from the copy with its events', async () => {
  const store = openStore(tmp())
  const w = world()
  await syncDav({ acct, store, dav: server(w) })
  delete w.calendar['/dav/cal/work/']
  const r = await syncDav({ acct, store, dav: server(w) })
  assert.deepEqual([r.calendars, r.events], [0, 0])
  assert.equal(store.davObjects('calendar', '/dav/cal/work/').length, 0)
  store.close()
})

test('a collection the server fails on is reported and the others are still copied', async () => {
  const store = openStore(tmp())
  const w = world()
  w.calendar['/dav/cal/broken/'] = { name: 'Broken', objects: {} }
  w.calendar['/dav/cal/work/'].name = 'Work'
  w.failIn = '/dav/cal/broken/'
  const r = await syncDav({ acct, store, dav: server(w) })
  assert.equal(r.events, 2)
  assert.deepEqual(r.failed.map((f) => [f.collection, f.error]), [['/dav/cal/broken/', 'server error']])
  assert.equal(r.contacts, 1)
  store.close()
})

test('an unreachable DAV server stops the sync and keeps what was copied', async () => {
  const store = openStore(tmp())
  const w = world()
  await syncDav({ acct, store, dav: server(w) })
  w.down = true
  await assert.rejects(syncDav({ acct, store, dav: server(w) }), /ECONNREFUSED/)
  assert.equal(store.davCounts().events, 2)
  store.close()
})

test('a stop request ends the sync between collections', async () => {
  const store = openStore(tmp())
  let n = 0
  const r = await syncDav({ acct, store, dav: server(world()), shouldStop: () => ++n > 1 })
  assert.equal(r.events + r.contacts <= 3, true)
  store.close()
})

test('an object with a change that has not reached the server, or is kept only here, is not replaced or removed', async () => {
  const col = '/dav/cal/work/'
  const store = openStore(tmp())
  const w = world()
  await syncDav({ acct, store, dav: server(w) })
  store.upsertObjects('calendar', col, [
    { href: `${col}a.ics`, etag: '', uid: 'a', data: ics('a', 'Mine') },
    { href: `${col}new.ics`, etag: '', uid: 'new', data: ics('new', 'Pending') },
    { href: `${col}kept.ics`, etag: '', uid: 'kept', data: ics('kept', 'Kept here') },
  ])
  const put = (name, extra = {}) => store.enqueue({ kind: 'dav-put', folder: col, uid: 0, payload: { type: 'calendar', href: `${col}${name}.ics`, ...extra } })
  put('a')
  put('new')
  const kept = put('kept', { unsaved: true })
  store.failOp(kept, 'refused')
  store.removeObjects('calendar', [`${col}b.ics`])
  store.enqueue({ kind: 'dav-delete', folder: col, uid: 0, payload: { type: 'calendar', href: `${col}b.ics` } })
  const summaries = () => store.davObjects('calendar', col).map((o) => /SUMMARY:(.*)/.exec(o.data)[1].trim()).sort()
  await syncDav({ acct, store, dav: server(w) })
  assert.deepEqual(summaries(), ['Kept here', 'Mine', 'Pending'])
  for (const op of store.pending()) store.completeOp(op.id)
  store.dismissFailed()
  await syncDav({ acct, store, dav: server(w) })
  assert.deepEqual(summaries(), ['Planning', 'Review'])
  store.close()
})

test('a calendar-only home copies tasks even when address book discovery fails', async () => {
  const store = openStore(tmp())
  const path = '/dav/cal/work/'
  const dav = {
    async resolveBase(_acct, kind) {
      if (kind === 'cards') throw new Error('DAV discovery: no addressbook-home-set on principal /user/')
      return { basePath: '/dav/cal/' }
    },
    async request(method, url, body) {
      if (method === 'PROPFIND') {
        return { body: ms([resp('https://dav.example.test' + path, '<d:displayname>Work</d:displayname><d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>')]) }
      }
      assert.equal(url, path)
      const task = body.includes('calendar-multiget') ? '<c:calendar-data>BEGIN:VTODO\r\nUID:water\r\nSUMMARY:Water plants\r\nEND:VTODO</c:calendar-data>' : ''
      return { body: ms([resp('https://dav.example.test' + path + 'water.ics', '<d:getetag>"t1"</d:getetag>' + task)]) }
    }
  }
  try {
    await assert.rejects(syncDav({ acct, store, dav }), /no addressbook-home-set/)
    assert.equal(store.collections('task')[0]?.href, path)
    assert.equal(store.davObjects('task', path)[0]?.href, path + 'water.ics')
    assert.equal(store.davObjects('task', path)[0]?.uid, 'water')
  } finally {
    store.close()
  }
})

test('calendar sync binds the multiget revision to the content and refetches an unverified legacy row', async () => {
  const store = openStore(tmp())
  const work = '/dav/cal/work/'
  const w = world()
  store.upsertObjects('calendar', work, [{ href: work + 'a.ics', etag: 'e1', data: ics('a', 'Legacy'), uid: 'a', verified: false }])
  w.calendar[work].objects['a.ics'].reportTag = '"newer"'
  w.calendar[work].objects['b.ics'].reportTag = 'W/"e2"'
  await syncDav({ acct, store, dav: server(w) })
  const [fresh, weak] = store.davObjects('calendar', work)
  assert.match(fresh.data, /Planning/)
  assert.deepEqual([fresh.etag, fresh.verified], ['newer', 1])
  assert.equal(weak.verified, 0)
  assert.match(weak.data, /Review/)
  store.close()
})

test('a calendar listing with a newly weak validator forces a fresh report despite identical token text', async () => {
  const store = openStore(tmp())
  const work = '/dav/cal/work/'
  const w = world()
  await syncDav({ acct, store, dav: server(w) })
  const a = w.calendar[work].objects['a.ics']
  a.listTag = 'W/"e1"'
  a.reportTag = 'W/"e1"'
  a.data = ics('a', 'Refetched')
  await syncDav({ acct, store, dav: server(w) })
  const [fresh] = store.davObjects('calendar', work)
  assert.match(fresh.data, /Refetched/)
  assert.equal(fresh.verified, 0)
  store.close()
})
