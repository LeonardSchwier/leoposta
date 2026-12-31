import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'offread-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-offread-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { getPoolFor } = await import('./lib/imap.js')
const { openStore } = await import('./lib/offline/store.js')
const { listEntry } = await import('./lib/messageEntry.js')

const EMAIL = 'tester@example.test'
const H = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
let server, base, pool, ensure

const mime = (uid) => Buffer.from([
  'From: Erika Muster <erika@example.test>', `To: ${EMAIL}`, `Subject: Mail ${uid}`, `Message-ID: <m${uid}@example.test>`,
  'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '',
  '--b', 'Content-Type: text/plain; charset=utf-8', '', `body ${uid} zebra`, '--b',
  'Content-Type: text/plain; name="note.txt"', 'Content-Disposition: attachment; filename="note.txt"', '', `file ${uid}`, '--b--', ''].join('\r\n'))

function seed() {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  store.setFolder('INBOX', { uidvalidity: 1, uidnext: 4, delimiter: '/' })
  for (const uid of [1, 2, 3]) {
    const { entry } = listEntry({ uid, flags: new Set(), internalDate: new Date(`2024-03-0${uid}T09:00:00Z`), envelope: { subject: `Mail ${uid}`, from: [{ name: 'Erika Muster', address: 'erika@example.test' }], to: [{ address: EMAIL }] } }, 'INBOX')
    store.putMessages('INBOX', [{ uid, flags: [], date: `2024-03-0${uid}T09:00:00Z`, subject: `Mail ${uid}`, from: 'Erika Muster <erika@example.test>', to: EMAIL, entry }])
    if (uid !== 3) store.saveBody('INBOX', uid, mime(uid), `body ${uid} zebra`, `body ${uid} zebra`)
  }
  store.close()
}

function failWith(err) {
  const client = {
    usable: true, authenticated: 'x', mailbox: {},
    async noop() {},
    async getMailboxLock() { throw err },
    async list() { throw err },
    async search() { throw err },
  }
  pool.ensure = async () => client
}
const down = () => { pool.ensure = ensure; pool.client = null; pool.connectP = null }
const get = async (p) => { const r = await fetch(`${base}${p}`, { headers: H }); return { status: r.status, r, body: await r.clone().json().catch(() => null) } }

before(async () => {
  state.accounts = [{ id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x' }]
  state.rules = []
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  pool = getPoolFor(state.accounts[0])
  ensure = pool.ensure
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('without a copy an unreachable server is an error, as before', async () => {
  down()
  const r = await get('/api/messages?folder=INBOX')
  assert.equal(r.status, 500)
  assert.equal(r.body.offline, undefined)
})

test('with a copy and an unreachable server the list, a message, its headers, folders and search come from the copy', async () => {
  seed()
  down()
  const list = await get('/api/messages?folder=INBOX&limit=2')
  assert.equal(list.status, 200)
  assert.equal(list.body.offline, true)
  assert.deepEqual(list.body.messages.map((m) => m.id), ['3', '2'])

  const msg = await get('/api/message/2?folder=INBOX')
  assert.equal(msg.status, 200)
  assert.equal(msg.body.offline, true)
  assert.match(msg.body.body, /body 2 zebra/)
  assert.deepEqual(msg.body.attachments.map((a) => a.filename), ['note.txt'])

  const notCopied = await get('/api/message/3?folder=INBOX')
  assert.equal(notCopied.status, 503)
  assert.equal(notCopied.body.code, 'offline_not_copied')
  assert.match(notCopied.body.error, /not been copied/)

  const headers = await get('/api/message/2/headers?folder=INBOX')
  assert.equal(headers.status, 200)
  assert.match(headers.body.headers, /Subject: Mail 2/)

  const folders = await get('/api/folders')
  assert.equal(folders.status, 200)
  assert.deepEqual(folders.body.folders.map((f) => [f.id, f.exists]), [['INBOX', 3]])
  assert.equal(folders.body.offline, true)

  const found = await get('/api/search?q=zebra&folder=INBOX')
  assert.equal(found.status, 200)
  assert.equal(found.body.offline, true)
  assert.deepEqual(found.body.messages.map((m) => m.id).sort(), ['1', '2'])
})

test('an attachment downloads from the copy while the server is unreachable', async () => {
  down()
  const msg = await get('/api/message/1?folder=INBOX')
  const id = msg.body.attachments[0].id
  const r = await fetch(`${base}/api/message/1/attachment/${id}?folder=INBOX`, { headers: H })
  assert.equal(r.status, 200)
  assert.equal(await r.text(), 'file 1')
})

test('a refusal or a wrong password is shown, never hidden behind the copy', async () => {
  failWith(Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'no access' }))
  assert.equal((await get('/api/messages?folder=INBOX')).status, 500)
  failWith(Object.assign(new Error('Invalid credentials'), { authenticationFailed: true }))
  assert.equal((await get('/api/messages?folder=INBOX')).status, 500)
})

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(body) })
const del = (p) => fetch(`${base}${p}`, { method: 'DELETE', headers: H })
const peek = async (fn) => {
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  try { return fn(store) } finally { store.close() }
}

test('offline, flags change the copy at once and are queued for the server', async () => {
  down()
  const base0 = await peek((s) => s.pending().length)
  const r = await post('/api/message/1/flags', { folder: 'INBOX', add: ['\\Seen', '\\Flagged'], remove: [] })
  assert.equal(r.status, 200)
  assert.deepEqual(await r.json(), { success: true, queued: true })
  const list = await get('/api/messages?folder=INBOX')
  assert.deepEqual(list.body.messages.find((m) => m.id === '1').flags, ['\\Seen', '\\Flagged'])
  assert.deepEqual(await peek((s) => s.pending().slice(base0).map((o) => [o.kind, o.folder, o.uid, o.payload])), [['flags', 'INBOX', 1, { add: ['\\Seen', '\\Flagged'], remove: [] }]])
})

test('offline, delete and move take the message out of its folder and are queued in order', async () => {
  down()
  const base1 = await peek((s) => s.pending().length)
  const d = await del('/api/message/2?folder=INBOX')
  assert.equal(d.status, 200)
  assert.equal((await d.json()).queued, true)
  const m = await post('/api/message/3/move', { from: 'INBOX', toSpecialUse: '\\Archive' })
  assert.equal(m.status, 200)
  assert.equal((await m.json()).queued, true)
  const list = await get('/api/messages?folder=INBOX')
  assert.deepEqual(list.body.messages.map((x) => x.id), ['1'])
  const ops = await peek((s) => s.pending().map((o) => [o.kind, o.uid, o.payload]))
  assert.deepEqual(ops.slice(base1), [['delete', 2, {}], ['move', 3, { special: '\\Archive' }]])
})

test('a message that is not in the copy, a refusal and a missing copy are not queued', async () => {
  down()
  const before = await peek((s) => s.pending().length)
  assert.equal((await post('/api/message/99/flags', { folder: 'INBOX', add: ['\\Seen'] })).status, 500)
  failWith(Object.assign(new Error('Command failed'), { responseStatus: 'NO', responseText: 'no access' }))
  assert.equal((await post('/api/message/1/flags', { folder: 'INBOX', add: ['\\Seen'] })).status, 500)
  assert.equal(await peek((s) => s.pending().length), before)
})

test('opening an unread message offline marks it read in the copy and queues that for the server, once', async () => {
  down()
  await peek((s) => { s.applyFlags('INBOX', 1, [], ['\\Seen', '\\Flagged']) })
  const before = await peek((s) => s.pending().length)
  const first = await get('/api/message/1?folder=INBOX')
  assert.equal(first.status, 200)
  assert.deepEqual(first.body.flags, ['\\Seen'])
  const second = await get('/api/message/1?folder=INBOX')
  assert.deepEqual(second.body.flags, ['\\Seen'])
  const ops = await peek((s) => s.pending().slice(before))
  assert.deepEqual(ops.map((o) => [o.kind, o.uid, o.payload]), [['flags', 1, { add: ['\\Seen'], remove: [] }]])
  assert.equal((await get('/api/message/3?folder=INBOX')).status, 404)
  assert.equal(await peek((s) => s.pending().length), before + 1)
})

test('a connection that drops while the pool holds it is answered from the copy, not with a 500', async () => {
  failWith(new Error('Unexpected close'))
  const list = await get('/api/messages?folder=INBOX')
  assert.equal(list.status, 200)
  assert.equal(list.body.offline, true)
  assert.equal((await get('/api/folders')).status, 200)
})

test('a copied calendar part remains readable when IMAP is down but cannot authorize any invitation action', async () => {
  const organizer = 'planning@example.test'
  const calendar = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//Review//EN', 'METHOD:REQUEST',
    'BEGIN:VEVENT', 'UID:copied-event', 'DTSTAMP:20261010T070000Z', 'DTSTART:20271012T090000Z',
    'DTEND:20271012T093000Z', 'SUMMARY:Remote review', 'ORGANIZER:mailto:' + organizer,
    'ATTENDEE;RSVP=TRUE;PARTSTAT=NEEDS-ACTION:mailto:' + EMAIL, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')
  const mail = Buffer.from([
    'From: ' + organizer, 'To: ' + EMAIL, 'Subject: Remote review', 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="review"', '',
    '--review', 'Content-Type: text/plain; charset=utf-8', '', 'Visible agenda', '--review',
    'Content-Type: text/calendar; charset=utf-8; method=REQUEST', '', calendar, '--review--', '',
  ].join('\r\n'))
  const store = openStore(path.join(DATA_DIR, 'offline', 'acct-test'))
  store.setFolder('INBOX', { uidvalidity: 1, uidnext: 25, delimiter: '/' })
  const { entry } = listEntry({ uid: 24, flags: new Set(), internalDate: new Date('2026-03-01T10:00:00Z'), envelope: { subject: 'Remote review', from: [{ address: organizer }], to: [{ address: EMAIL }] } }, 'INBOX')
  store.putMessages('INBOX', [{ uid: 24, flags: [], date: '2026-03-01T10:00:00Z', subject: 'Remote review', from: organizer, to: EMAIL, entry }])
  store.saveBody('INBOX', 24, mail, 'Visible agenda', 'Visible agenda')
  store.close()
  down()
  const pathOf = '/api/message/24'
  const shown = await get(pathOf + '?folder=INBOX')
  assert.equal(shown.body.offline, true)
  assert.equal(shown.body.invitation.uid, 'copied-event')
  for (const action of ['reply', 'add', 'remove']) {
    const response = await fetch(base + pathOf + '/invitation/' + action + '?folder=INBOX&calendar=/work/&confirm=1', {
      method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ partstat: 'ACCEPTED' }),
    })
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, 'invitation_offline')
  }
  const state = await get(pathOf + '/invitation?folder=INBOX')
  assert.equal(state.status, 200)
  assert.equal(state.body.offline, true)
  assert.equal(state.body.invitation.summary, 'Remote review')
  assert.equal((await get(pathOf + '/headers?folder=INBOX')).status, 200)
})
