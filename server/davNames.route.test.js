import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

const TOKEN = 'names-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-names-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')

const EMAIL = 'erika@example.test'
const BOOK = '/dav/book/'
const CAL = '/dav/cal/'
const UID = 'a$b:c@example.test'
const safe = (uid) => `uid-${createHash('sha256').update(uid).digest('hex').slice(0, 32)}`
const event = (uid) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20270112T140000\r\nSUMMARY:Planung\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`
const todo = (uid) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:${uid}\r\nSUMMARY:Giessen\r\nEND:VTODO\r\nEND:VCALENDAR\r\n`
const vcard = (uid) => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:Erika Muster\r\nEND:VCARD\r\n`
let strict = true
let conflictFirst = false
let bodies = []
let held = {}
let calls = []
let matches = []
let dav, server, base

const refusal = (name) => {
  if (!strict) return 0
  if (conflictFirst && (name.startsWith('.') || name.includes('/') || name.length > 255)) return 409
  if (name.includes('/')) return 403
  if (name.length > 255) return 500
  return /^\.|[:'"*?,$`]/.test(name) ? 400 : 0
}

before(async () => {
  dav = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => { if (req.method === 'PUT') bodies.push(Buffer.concat(chunks).toString('utf8')) })
    const name = decodeURIComponent(req.url.split('/').pop())
    const refused = name ? refusal(name) : 0
    if (req.method === 'PUT' || req.method === 'DELETE') calls.push([req.method, req.url])
    if (req.method === 'PUT' && name === 'concurrent.ics') {
      matches.push(req.headers['if-match'])
      res.statusCode = 412
      res.end()
      return
    }
    if (req.method === 'DELETE') {
      matches.push(req.headers['if-match'])
      if (req.headers['if-match'] === '"original"') {
        res.statusCode = 412
        res.end()
        return
      }
    }
    const read = req.method === 'GET' && !refused
    res.statusCode = refused || (read ? (name in held ? 200 : 404) : req.method === 'PUT' || req.method === 'DELETE' ? 201 : 207)
    res.end(read ? held[name] ?? '' : '<d:multistatus xmlns:d="DAV:"/>')
  })
  await new Promise((r) => dav.listen(0, '127.0.0.1', r))
  state.accounts = [{ id: 'acct-names', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x', davUrl: `http://127.0.0.1:${dav.address().port}/dav/`, davUser: EMAIL, davPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => dav.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => { matches = []; calls = []; bodies = []; held = {}; strict = true; conflictFirst = false })

async function call(method, url, body) {
  const r = await fetch(base + url, {
    method, headers: { 'x-leoposta-token': TOKEN, 'x-account': EMAIL, 'content-type': 'application/json' }, body: body && JSON.stringify(body)
  })
  return { status: r.status, body: await r.json() }
}

const q = encodeURIComponent
const actions = (uid) => [
  ['calendar import', () => call('POST', '/api/calendar/import', { calendar: CAL, ics: event(uid) }), 'PUT', CAL, '.ics'],
  ['event save', () => call('PUT', '/api/calendar/event', { calendar: CAL, ics: event(uid), uid }), 'PUT', CAL, '.ics'],
  ['event delete', () => call('DELETE', `/api/calendar/event?calendar=${q(CAL)}&uid=${q(uid)}&etag=e1`), 'DELETE', CAL, '.ics'],
  ['contact import', () => call('POST', '/api/contacts/import', { book: BOOK, vcf: vcard(uid) }), 'PUT', BOOK, '.vcf'],
  ['contact save', () => call('PUT', '/api/contact', { book: BOOK, vcf: vcard(uid) }), 'PUT', BOOK, '.vcf'],
  ['contact delete', () => call('DELETE', `/api/contact?book=${q(BOOK)}&uid=${q(uid)}`), 'DELETE', BOOK, '.vcf'],
  ['task create', () => call('PUT', '/api/tasks/item', { list: CAL, uid, ics: todo(uid), create: true }), 'PUT', CAL, '.ics'],
]

test('a UID the server refuses in a path is stored under a name made from its hash, the same one every time', async () => {
  for (const uid of [UID, 'series/2027@example.test', '.hidden@example.test', `${'long'.repeat(70)}@example.test`]) {
    for (const [what, run, method, collection, ext] of actions(uid)) {
      calls = []
      for (const time of [1, 2]) assert.equal((await run()).status, 200, `${what} ${time} ${uid}`)
      const expected = [[method, `${collection}${q(uid)}${ext}`], [method, `${collection}${safe(uid)}${ext}`]]
      assert.deepEqual(calls, [...expected, ...expected], `${what} ${uid}`)
    }
  }
})

test('calendar export and reimport keep the same resource when the UID becomes escaped', async () => {
  for (const uid of ['a,b@example.test', 'a\\,b@example.test']) {
    calls = []
    const result = await call('POST', '/api/calendar/import', { calendar: CAL, ics: event(uid) })
    assert.equal(result.body.imported, 1)
    assert.deepEqual(calls.at(-1), ['PUT', CAL + safe('a,b@example.test') + '.ics'])
  }
})

test('a literal UID in the reserved filename range gets a separate resource', async () => {
  const uid = 'uid-' + 'a'.repeat(32)
  for (const [what, run, method, collection, ext] of actions(uid)) {
    calls = []
    assert.equal((await run()).status, 200, what)
    assert.deepEqual(calls, [[method, collection + safe(uid) + ext]], what)
  }
})

test('a UID conflict reported for the refused name still leads to the object under the other name', async () => {
  conflictFirst = true
  for (const uid of ['series/2027@example.test', '.hidden@example.test', `${'long'.repeat(70)}@example.test`]) {
    calls = []
    assert.equal((await call('POST', '/api/calendar/import', { calendar: CAL, ics: event(uid) })).body.imported, 1, uid)
    assert.deepEqual(calls.map((c) => c[1]), [`${CAL}${q(uid)}.ics`, `${CAL}${safe(uid)}.ics`], uid)
  }
})

test('an event is written with its UID escaped, so that the server does not cut it at a comma', async () => {
  assert.equal((await call('POST', '/api/calendar/import', { calendar: CAL, ics: event('a,b;c@example.test') })).status, 200)
  assert.equal((await call('PUT', '/api/calendar/event', { calendar: CAL, ics: event('a,b;c@example.test'), uid: 'a,b;c@example.test' })).status, 200)
  assert.equal((await call('PUT', '/api/calendar/event', { calendar: CAL, ics: event('d\\,e@example.test') })).status, 200)
  assert.deepEqual([...new Set(bodies.map((b) => /^UID:(.*)\r$/m.exec(b)[1]))], ['a\\,b\\;c@example.test', 'd\\,e@example.test'])
})

test('an object the server holds with an unescaped UID keeps that form when it is written again', async () => {
  strict = false
  const uid = 'a,b;c@example.test'
  held[`${uid}.ics`] = event(uid)
  held['moved.ics'] = event(uid)
  const href = `${CAL}${q(uid)}.ics`
  const writes = [
    ['edit', () => call('PUT', '/api/calendar/event', { calendar: CAL, ics: event(uid), uid, href, etag: 'r1' })],
    ['edit of the escaped form', () => call('PUT', '/api/calendar/event', { calendar: CAL, ics: event('a\\,b\\;c@example.test'), uid, href, etag: 'r1' })],
    ['move to another calendar', () => call('PUT', '/api/calendar/event', { calendar: '/dav/other/', ics: event(uid), uid, from: `${CAL}moved.ics` })],
    ['import', () => call('POST', '/api/calendar/import', { calendar: CAL, ics: event(uid) })],
  ]
  for (const [what, write] of writes) {
    bodies = []
    assert.equal((await write()).status, 200, what)
    assert.deepEqual(bodies.map((b) => /^UID:(.*)\r$/m.exec(b)[1]), [uid], what)
  }
})

test('a server that accepts the UID keeps the name it always had, with one request', async () => {
  strict = false
  for (const [what, run, method, collection, ext] of actions(UID)) {
    calls = []
    assert.equal((await run()).status, 200, what)
    assert.deepEqual(calls, [[method, `${collection}${q(UID)}${ext}`]], what)
  }
})

test('a stale path made from the UID still reaches the object, a path the server gave is used as it is', async () => {
  const stale = `${CAL}${q(UID)}.ics`
  assert.equal((await call('PUT', '/api/calendar/event', { calendar: CAL, ics: event(UID), uid: UID, href: stale, etag: 'r1' })).status, 200)
  assert.deepEqual(calls.map((c) => c[1]), [stale, `${CAL}${safe(UID)}.ics`])
  calls = []
  assert.equal((await call('DELETE', `/api/tasks/item?list=${q(CAL)}&uid=${q(UID)}&href=${q(stale)}&etag=e1`)).status, 200)
  assert.deepEqual(calls.map((c) => c[1]), [stale, `${CAL}${safe(UID)}.ics`])
  calls = []
  assert.equal((await call('DELETE', `/api/calendar/event?calendar=${q(CAL)}&uid=${q(UID)}&href=${q(`${CAL}other:name.ics`)}&etag=e1`)).status, 502)
  assert.deepEqual(calls.map((c) => c[1]), [`${CAL}other:name.ics`])
})

test('calendar DELETE uses the displayed revision and reports a stale resource without a retry', async () => {
  const href = CAL + 'single.ics'
  const response = await call('DELETE', '/api/calendar/event?calendar=' + q(CAL) + '&uid=single&href=' + q(href) + '&etag=original')
  assert.equal(response.status, 409)
  assert.match(response.body.error, /changed/)
  assert.deepEqual(calls, [['DELETE', href]])
  assert.deepEqual(matches, ['"original"'])
})

test('calendar DELETE rejects missing, weak and ambiguous validators before contacting the provider', async () => {
  for (const tag of ['', 'W/"revision"', '*', 'one","two', 'one\r\ntwo']) {
    const response = await call('DELETE', '/api/calendar/event?calendar=' + q(CAL) + '&uid=single&href=' + q(CAL + 'single.ics') + '&etag=' + q(tag))
    assert.equal(response.status, 409)
    assert.match(response.body.error, /verified/)
    assert.match(response.body.error, /Refresh the calendar online/)
    assert.doesNotMatch(response.body.error, /delet/i)
  }
  assert.deepEqual(calls, [])
})

test('a calendar move cannot create a destination before the source has a verifiable revision', async () => {
  const from = '/dav/source/meeting.ics'
  for (const etag of ['', 'W/"weak"', '*']) {
    const response = await call('PUT', '/api/calendar/event', { calendar: CAL, uid: 'meeting', ics: event('meeting'), from, moveSource: { calendar: '/dav/source/', etag } })
    assert.equal(response.status, 409)
    assert.match(response.body.error, /verified/)
    assert.match(response.body.error, /Refresh the calendar online/)
    assert.doesNotMatch(response.body.error, /delet/i)
  }
  assert.deepEqual(calls, [])
})

test('a calendar edit without a strong displayed validator never issues a PUT', async () => {
  for (const etag of [undefined, '', 'W/"v1"', '*']) {
    const response = await call('PUT', '/api/calendar/event', { calendar: CAL, href: CAL + 'single.ics', ics: event('single'), etag })
    assert.equal(response.status, 409)
    assert.match(response.body.error, /verified/)
    assert.match(response.body.error, /Refresh the calendar online/)
    assert.doesNotMatch(response.body.error, /delet/i)
  }
  assert.deepEqual(calls, [])
})

test('calendar PUT never retries a stale series against a newer revision', async () => {
  const href = CAL + 'concurrent.ics'
  const response = await call('PUT', '/api/calendar/event', { calendar: CAL, href, ics: event('concurrent'), etag: 'v1' })
  assert.equal(response.status, 409)
  assert.match(response.body.error, /changed/)
  assert.deepEqual(matches, ['"v1"'])
  assert.deepEqual(calls, [['PUT', href]])
})
