import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'tasks-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-tasks-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { openStore } = await import('./lib/offline/store.js')
const { flushDavOutbox } = await import('./lib/offline/davOps.js')

const EMAIL = 'erika@example.test'
const LIST = '/dav/tasks/'
const todo = (uid, summary) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:${uid}\r\nSUMMARY:${summary}\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`
const calls = []
let absolute = false
let answer = 201
let dav, server, base

before(async () => {
  dav = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, headers: req.headers, body })
      if (req.method === 'PROPFIND') {
        res.statusCode = 207
        return res.end('<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>https://dav.example.test/dav/tasks/</d:href><d:propstat><d:prop><d:displayname>Home</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set></d:prop></d:propstat></d:response></d:multistatus>')
      }
      if (req.method === 'REPORT') {
        res.statusCode = 207
        return res.end(`<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>${absolute ? 'https://dav.example.test' : ''}${LIST}a.ics</d:href><d:propstat><d:prop><d:getetag>"e1"</d:getetag><c:calendar-data>${todo('a', 'Water plants')}</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>`)
      }
      res.statusCode = answer
      res.setHeader('ETag', '"e2"')
      res.end()
    })
  })
  await new Promise((r) => dav.listen(0, '127.0.0.1', r))
  state.accounts = [
    { id: 'acct-tasks', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', davUrl: `http://127.0.0.1:${dav.address().port}/dav/`, davUser: EMAIL, davPass: 'x' },
    { id: 'acct-down', email: 'max@example.test', imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: 'max@example.test', imapPass: 'x', davUrl: 'http://127.0.0.1:1/dav/' }
  ]
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-down'))
  const old = 'https://dav.example.test' + LIST
  store.setCollections('task', [{ href: old, name: 'Home' }])
  store.upsertObjects('task', old, [{ href: old + 'a.ics', etag: 'e1', uid: 'a', data: todo('a', 'Water plants') }])
  store.close()
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => dav.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => { calls.length = 0; answer = 201; absolute = false })

const send = async (method, url, body, account = EMAIL) => {
  const r = await fetch(`${base}${url}`, { method, headers: { 'x-leoposta-token': TOKEN, 'x-account': account, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, body: await r.json() }
}
const item = (extra = {}) => ({ list: LIST, uid: 'a', ics: todo('a', 'Water plants'), href: `${LIST}a.ics`, etag: 'e1', ...extra })
const del = (etag, account, href = `${LIST}a.ics`) => send('DELETE', `/api/tasks/item?list=${encodeURIComponent(LIST)}&uid=a&href=${encodeURIComponent(href)}&etag=${etag}`, null, account)

test('the tasks of a list are read with their etag', async () => {
  const r = await send('GET', `/api/tasks?list=${encodeURIComponent(LIST)}`)
  assert.equal(r.status, 200)
  assert.deepEqual(r.body.tasks.map((t) => [t.uid, t.summary, t.etag, t.href]), [['a', 'Water plants', 'e1', `${LIST}a.ics`]])
  assert.equal((await send('GET', '/api/tasks?list=relative')).status, 400)
})

test('a change is sent with If-Match, a new task with If-None-Match, never without a condition', async () => {
  assert.equal((await send('PUT', '/api/tasks/item', item())).body.etag, 'e2')
  await send('PUT', '/api/tasks/item', item({ create: true, href: undefined, etag: undefined }))
  await send('PUT', '/api/tasks/item', item({ etag: undefined }))
  assert.deepEqual(calls.map((c) => [c.url, c.headers['if-match'], c.headers['if-none-match']]), [[`${LIST}a.ics`, '"e1"', undefined], [`${LIST}a.ics`, undefined, '*'], [`${LIST}a.ics`, '""', undefined]])
})

test('a task changed on the server is neither overwritten nor deleted', async () => {
  answer = 412
  const put = await send('PUT', '/api/tasks/item', item())
  assert.equal(put.status, 409)
  assert.equal(put.body.error, 'It was changed elsewhere meanwhile. Open it again.')
  assert.equal((await del('e1')).status, 409)
  assert.equal((await send('PUT', '/api/tasks/item', item({ create: true }))).body.error, 'This task already exists.')
})

test('bad input does not reach the server', async () => {
  for (const extra of [{ ics: 'nonsense' }, { uid: '' }, { href: '/dav/other/a.ics' }, { href: `${LIST}%2e%2e/x.ics` }, { list: '/dav/../' }, { list: '/dav/%2e%2e/', href: undefined }, { list: '/dav/.%2E/', href: undefined }, { list: '/dav/a%2F..%2Fb/', href: undefined }]) {
    assert.equal((await send('PUT', '/api/tasks/item', item(extra))).status, 400, JSON.stringify(extra))
  }
  assert.equal((await del('e1', EMAIL, '/dav/other/a.ics')).status, 400)
  assert.equal(calls.length, 0)
})

test('a new list is made for tasks only and its name is escaped', async () => {
  const r = await send('POST', '/api/tasks/lists', { name: 'Home <1>' })
  assert.equal(r.status, 200)
  assert.equal(calls[0].method, 'MKCALENDAR')
  assert.match(calls[0].body, /<d:displayname>Home &lt;1&gt;<\/d:displayname>/)
  assert.match(calls[0].body, /<c:comp name="VTODO"\/>/)
  assert.equal(r.body.list.href, calls[0].url)
  assert.equal((await send('POST', '/api/tasks/lists', { name: '  ' })).status, 400)
})

test('offline, tasks come from the copy of their account and changes are queued with the etag they were read with', async () => {
  const down = 'max@example.test'
  const lists = await send('GET', '/api/tasks/lists', null, down)
  assert.deepEqual([lists.body.offline, lists.body.lists], [true, [{ href: LIST, name: 'Home' }]])
  const read = await send('GET', `/api/tasks?list=${encodeURIComponent(LIST)}`, null, down)
  assert.deepEqual(read.body.tasks.map((t) => [t.summary, t.etag]), [['Water plants', 'e1']])
  assert.equal((await send('PUT', '/api/tasks/item', item({ etag: 'old' }), down)).status, 409)
  assert.equal((await del('old', down)).status, 409)
  const made = await send('PUT', '/api/tasks/item', { list: LIST, uid: 'b', ics: todo('b', 'New'), create: true }, down)
  assert.equal(made.body.queued, true)
  assert.equal((await send('PUT', '/api/tasks/item', { list: LIST, uid: 'b', ics: todo('b', 'New'), create: true }, down)).status, 409)
  assert.equal((await send('PUT', '/api/tasks/item', item(), down)).body.queued, true)
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-down'))
  const sent = []
  await flushDavOutbox({ acct: state.accounts[1], store, dav: { request: async (method, href, data, type, acct, depth, headers) => { sent.push([method, href, headers]); return { headers: { etag: '"n"' } } } } })
  store.close()
  assert.deepEqual(sent, [['PUT', `${LIST}b.ics`, { 'If-None-Match': '*' }], ['PUT', `${LIST}a.ics`, { 'If-Match': '"e1"' }]])
})

test('offline, the delete of a step waits for the delete of its task', async () => {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-down'))
  store.dismissFailed()
  for (const op of store.pending()) store.completeOp(op.id)
  store.upsertObjects('task', LIST, [{ href: `${LIST}p.ics`, etag: 'p1', uid: 'p', data: todo('p', 'Parent') }, { href: `${LIST}s.ics`, etag: 's1', uid: 's', data: todo('s', 'Step') }])
  store.close()
  const remove = (name, etag, parent) => send('DELETE', `/api/tasks/item?list=${encodeURIComponent(LIST)}&uid=${name}&href=${encodeURIComponent(`${LIST}${name}.ics`)}&etag=${etag}${parent ? `&parent=${encodeURIComponent(`${LIST}${parent}.ics`)}` : ''}`, null, 'max@example.test')
  assert.equal((await remove('p', 'p1')).body.queued, true)
  assert.equal((await remove('s', 's1', 'p')).body.queued, true)
  const after = openStore(path.join(DATA_DIR, 'offline', 'acct-down'))
  const [parent, step] = after.pending()
  after.close()
  assert.equal(step.payload.after, parent.id)
})

test('absolute list and item responses give the UI paths that open and save', async () => {
  absolute = true
  const result = await send('GET', '/api/tasks/lists')
  assert.deepEqual(result.body.lists, [{ href: LIST, name: 'Home' }])
  const list = result.body.lists[0].href
  const opened = await send('GET', '/api/tasks?list=' + encodeURIComponent(list))
  const [task] = opened.body.tasks
  assert.equal((await send('PUT', '/api/tasks/item', item({ list, href: task.href }))).status, 200)
  assert.equal(calls.at(-1).url, LIST + 'a.ics')
})
