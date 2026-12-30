import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'conversation-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-conversation-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { getPoolFor } = await import('./lib/imap.js')
const { conversationOf, idsIn, LIMITS } = await import('./lib/conversation.js')

const EMAIL = 'tester@example.test'
const H = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
let server, base

const mail = (uid, id, { replyTo, references, day = uid, subject = 'Plan', flags = [] } = {}) => ({
  uid,
  flags: new Set(flags),
  internalDate: new Date(Date.UTC(2026, 0, day)),
  envelope: { messageId: id, inReplyTo: replyTo, subject, date: new Date(Date.UTC(2026, 0, day)), from: [{ address: 'erika@example.test' }], to: [{ address: EMAIL }] },
  headers: Buffer.from(references ? `References: ${references.join('\r\n ')}\r\n\r\n` : '\r\n')
})

function fake(folders, { refuse = [] } = {}) {
  const searches = []
  let open = ''
  const matches = (m, term) => Object.entries(term.header).some(([name, value]) => {
    if (name === 'message-id') return (m.envelope.messageId || '').includes(value)
    if (name === 'in-reply-to') return (m.envelope.inReplyTo || '').includes(value)
    return m.headers.toString().includes(value)
  })
  const client = {
    async list() {
      return Object.keys(folders).map((p) => ({ path: p, name: p.split('.').pop(), specialUse: p === 'Sent' ? '\\Sent' : p === 'Archive' ? '\\Archive' : undefined, flags: new Set() }))
    },
    async getMailboxLock(p) { open = p; return { release() {} } },
    async fetchOne(uid) { return folders[open].find((m) => m.uid === Number(uid)) || false },
    async search(criteria) {
      if (refuse.includes(open)) return false
      searches.push([open, criteria.or.length])
      return folders[open].filter((m) => criteria.or.some((t) => matches(m, t))).map((m) => m.uid)
    },
    async *fetch(uids) { for (const m of folders[open]) if (uids.includes(m.uid)) yield m }
  }
  return { client, searches, run: (fn) => fn(client) }
}

const shown = (r) => r.messages.map((m) => `${m.folder}/${m.id}`)

test('ids are taken from header text only in angle brackets', () => {
  assert.deepEqual(idsIn('<a@example.test> junk <b@example.test>'), ['<a@example.test>', '<b@example.test>'])
  assert.deepEqual(idsIn('<a "quoted"> <> plain@example.test'), [])
})

test('the thread is found by ids across folders, oldest first, not by subject', async () => {
  const f = fake({
    INBOX: [
      mail(1, '<root@example.test>', { day: 1 }),
      mail(2, '<third@example.test>', { day: 3, replyTo: '<mine@example.test>', references: ['<root@example.test>', '<mine@example.test>'] }),
      mail(3, '<other@example.test>', { day: 4 })
    ],
    Sent: [mail(7, '<mine@example.test>', { day: 2, replyTo: '<root@example.test>' })],
    Spam: [mail(9, '<spam@example.test>', { references: ['<root@example.test>'] })]
  })
  const r = await conversationOf(f.run, { folder: 'INBOX', uid: 2 })
  assert.deepEqual(shown(r), ['INBOX/1', 'Sent/7', 'INBOX/2'])
  assert.deepEqual(r.messages.map((m) => m.current), [false, false, true])
  assert.equal(r.truncated, false)
  assert.deepEqual(r.failed, [])
  assert.ok(f.searches.length <= LIMITS.folders * LIMITS.rounds)
  assert.ok(f.searches.every(([folder]) => folder !== 'Spam'))
})

test('a second round follows a reply that only names its parent', async () => {
  const f = fake({
    INBOX: [mail(1, '<a@example.test>'), mail(3, '<c@example.test>', { replyTo: '<b@example.test>' })],
    Sent: [mail(2, '<b@example.test>', { replyTo: '<a@example.test>' })]
  })
  assert.deepEqual(shown(await conversationOf(f.run, { folder: 'INBOX', uid: 1 })), ['INBOX/1', 'Sent/2', 'INBOX/3'])
})

test('copies with the same Message-ID appear once and drafts not at all', async () => {
  const f = fake({
    INBOX: [mail(1, '<a@example.test>'), mail(2, '<b@example.test>', { replyTo: '<a@example.test>' })],
    Sent: [mail(5, '<b@example.test>', { replyTo: '<a@example.test>' }), mail(6, '<d@example.test>', { replyTo: '<a@example.test>', flags: ['\\Draft'] })]
  })
  assert.deepEqual(shown(await conversationOf(f.run, { folder: 'INBOX', uid: 1 })), ['INBOX/1', 'INBOX/2'])
})

test('a long thread is cut to the limit and keeps the opened message', async () => {
  const replies = Array.from({ length: 50 }, (_, i) => mail(i + 2, `<r${i}@example.test>`, { replyTo: '<a@example.test>', day: i + 2 }))
  const f = fake({ INBOX: [mail(1, '<a@example.test>', { day: 1 }), ...replies] })
  const r = await conversationOf(f.run, { folder: 'INBOX', uid: 1 })
  assert.equal(r.messages.length, LIMITS.messages)
  assert.equal(r.truncated, true)
  assert.equal(r.messages[0].current, true)
})

test('a long References header is searched with a bounded number of ids', async () => {
  const references = Array.from({ length: 200 }, (_, i) => `<x${i}@example.test>`)
  const f = fake({ INBOX: [mail(1, '<a@example.test>', { references })] })
  const r = await conversationOf(f.run, { folder: 'INBOX', uid: 1 })
  assert.ok(f.searches.every(([, terms]) => terms <= LIMITS.ids * 3))
  assert.equal(r.truncated, true)
})

test('an Archive folder without the special-use mark is found by its name', async () => {
  const f = fake({ INBOX: [mail(1, '<a@example.test>')], 'Old.archive': [mail(2, '<b@example.test>', { replyTo: '<a@example.test>' })] })
  assert.deepEqual(shown(await conversationOf(f.run, { folder: 'INBOX', uid: 1 })), ['INBOX/1', 'Old.archive/2'])
})

test('a message without ids is alone and nothing is searched; a refused folder is named', async () => {
  const lonely = fake({ INBOX: [mail(1, undefined)] })
  assert.deepEqual(shown(await conversationOf(lonely.run, { folder: 'INBOX', uid: 1 })), ['INBOX/1'])
  assert.equal(lonely.searches.length, 0)
  const refusing = fake({ INBOX: [mail(1, '<a@example.test>')], Sent: [] }, { refuse: ['Sent'] })
  assert.deepEqual((await conversationOf(refusing.run, { folder: 'INBOX', uid: 1 })).failed, ['Sent'])
})

before(async () => {
  state.accounts = [{ id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapUser: EMAIL, imapPass: 'x' }]
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  await new Promise((r) => server.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

test('the route answers the thread, 404 for a missing message, 400 for bad input and 503 without a server', async () => {
  const pool = getPoolFor(state.accounts[0])
  const run = pool.run
  const f = fake({ INBOX: [mail(1, '<a@example.test>')] })
  pool.run = f.run
  const get = async (p) => { const r = await fetch(`${base}/api${p}`, { headers: H }); return { status: r.status, body: await r.json() } }
  const ok = await get('/message/1/thread?folder=INBOX')
  assert.equal(ok.status, 200)
  assert.equal(ok.body.messages.length, 1)
  assert.equal((await get('/message/8/thread?folder=INBOX')).status, 404)
  assert.equal((await get('/message/abc/thread?folder=INBOX')).status, 400)
  pool.run = async () => { throw Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }) }
  const down = await get('/message/1/thread?folder=INBOX')
  assert.equal(down.status, 503)
  assert.match(down.body.error, /needs the mail server/)
  pool.run = run
})

test('the last search round warns when a newly discovered id could have more replies', async () => {
  const thread = Array.from({ length: 4 }, (_, i) => mail(i + 1, `<m${i}@example.test>`, {
    replyTo: i ? `<m${i - 1}@example.test>` : undefined
  }))
  const f = fake({ INBOX: thread })
  const r = await conversationOf(f.run, { folder: 'INBOX', uid: 1 })
  assert.deepEqual(shown(r), ['INBOX/1', 'INBOX/2', 'INBOX/3'])
  assert.equal(f.searches.length, LIMITS.rounds)
  assert.equal(r.truncated, true)
})
