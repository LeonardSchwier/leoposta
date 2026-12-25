import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TOKEN = 'mailroutes-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-mailroutes-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { getPoolFor } = await import('./lib/imap.js')

const EMAIL = 'tester@example.test'
const authed = { 'x-leoposta-token': TOKEN, 'x-account': EMAIL }
const json = { ...authed, 'content-type': 'application/json' }

let server
let base

before(async () => {
  state.accounts = [{
    id: 'acct-test', email: EMAIL, imapHost: '127.0.0.1', imapPort: 1, imapTls: false,
    imapUser: EMAIL, imapPass: 'x'
  }]
  state.rules = []
  await new Promise((resolve) => { server = createApp().listen(0, '127.0.0.1', resolve) })
  base = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})

const crlf = (lines) => Buffer.from(lines.join('\r\n'), 'utf-8')
const structures = JSON.parse(
  fs.readFileSync(new URL('./fixtures/imapflow-bodystructure.json', import.meta.url), 'utf-8')
)

function message(uid, { flags = [], source, bodyStructure, subject = `Subject ${uid}` } = {}) {
  return {
    uid,
    flags: new Set(flags),
    internalDate: new Date('2026-11-01T10:00:00Z'),
    envelope: {
      date: new Date('2026-11-01T09:00:00Z'),
      subject,
      from: [{ name: 'Alice', address: 'alice@example.test' }],
      to: [{ address: EMAIL }]
    },
    bodyStructure,
    source: source ?? crlf([
      'From: Alice <alice@example.test>', `Subject: ${subject}`, 'Content-Type: text/plain', '', 'hello'
    ])
  }
}

function makeFakeClient({ messages = [], addResult = true, removeResult = true, mailboxes = [], refuse = {}, arriving = [], searchResult = [] } = {}) {
  const calls = []
  const client = {
    usable: true,
    authenticated: 'tester',
    calls,
    mailbox: { exists: messages.length, unseen: messages.filter((m) => !m.flags.has('\\Seen')).length },
    async getMailboxLock(p) {
      calls.push(['lock', p])
      return { path: p, release() { calls.push(['release']) } }
    },
    fetch(range, query, opts) {
      calls.push(['fetch', range, query, opts])
      const onlyUids = Object.keys(query).length === 1 && query.uid
      return (async function* () {
        for (const m of messages) {
          if (Array.isArray(range) && !range.includes(m.uid)) continue
          if (onlyUids) yield { uid: m.uid }
          else {
            const { source, ...rest } = m
            yield rest
          }
        }
      })()
    },
    async fetchOne(range, query, opts) {
      calls.push(['fetchOne', range, query, opts])
      const found = opts?.uid ? messages.find((m) => m.uid === Number(range)) : messages[Number(range) - 1]
      if (!found) return false
      if (query.headers === true && !query.source) {
        const raw = found.source.toString('latin1')
        const end = raw.indexOf('\r\n\r\n')
        return { uid: found.uid, headers: Buffer.from(end < 0 ? raw : raw.slice(0, end + 4), 'latin1') }
      }
      return { ...found }
    },
    async messageFlagsAdd(range, flags, opts) { calls.push(['messageFlagsAdd', range, flags, opts]); return addResult },
    async messageFlagsRemove(range, flags, opts) { calls.push(['messageFlagsRemove', range, flags, opts]); return removeResult },
    async list(opts) { calls.push(['list', opts]); return mailboxes },
    async search(query, opts) { calls.push(['search', query, opts]); return searchResult },
    async mailboxCreate(p) { calls.push(['mailboxCreate', p]); return { path: p, created: true } },
    async mailboxRename(p, to) { calls.push(['mailboxRename', p, to]); return { path: p, newPath: to } },
    async mailboxDelete(p) {
      calls.push(['mailboxDelete', p])
      if (refuse.delete) {
        const err = new Error('Command failed')
        err.responseStatus = 'NO'
        err.responseText = refuse.delete
        throw err
      }
      const i = mailboxes.findIndex((m) => m.path === p)
      if (i >= 0) mailboxes.splice(i, 1)
      return { path: p }
    },
    async noop() {
      calls.push(['noop'])
      messages.push(...arriving.splice(0))
      client.mailbox.exists = messages.length
    },
    logout() { calls.push(['logout']); return Promise.resolve() }
  }
  return client
}

let fake
function useClient(opts) {
  fake = makeFakeClient(opts)
  const pool = getPoolFor(state.accounts[0])
  pool.client = fake
  pool.connectP = null
  return fake
}
const names = (client) => client.calls.map((c) => c[0])
const find = (client, name) => client.calls.find((c) => c[0] === name)

beforeEach(() => { fake = null })

async function setFlags(id, body) {
  const res = await fetch(`${base}/api/message/${id}/flags`, { method: 'POST', headers: json, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}
async function getMessage(id, query = 'folder=INBOX') {
  const res = await fetch(`${base}/api/message/${id}?${query}`, { headers: authed })
  return { status: res.status, body: await res.json() }
}

test('starring a message adds \\Flagged by UID through messageFlagsAdd (messageFlags does not exist in ImapFlow)', async () => {
  const c = useClient({ messages: [message(7)] })
  const res = await setFlags(7, { folder: 'INBOX', add: ['\\Flagged'], remove: [] })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { success: true })
  assert.deepEqual(find(c, 'messageFlagsAdd').slice(1), [7, ['\\Flagged'], { uid: true }])
  assert.ok(!names(c).includes('messageFlagsRemove'))
  assert.ok(!names(c).includes('logout'), 'a flag change must not drop the IMAP connection')
  assert.ok(names(c).includes('release'), 'the mailbox lock is released')
})

test('marking unread removes \\Seen; add and remove in one request run both', async () => {
  const c = useClient({ messages: [message(7, { flags: ['\\Seen'] })] })
  const res = await setFlags(7, { folder: 'INBOX', add: ['$Work'], remove: ['\\Seen'] })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'messageFlagsAdd').slice(1), [7, ['$Work'], { uid: true }])
  assert.deepEqual(find(c, 'messageFlagsRemove').slice(1), [7, ['\\Seen'], { uid: true }])
})

test('the flag names the UI and common servers use are accepted', async () => {
  const c = useClient({ messages: [message(7)] })
  const names_ = ['\\Seen', '\\Flagged', '\\Answered', '$Forwarded', '$MDNSent', '$label1', 'NonJunk', 'Junk']
  const res = await setFlags(7, { folder: 'INBOX', add: names_, remove: [] })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'messageFlagsAdd')[2], names_)
})

test('if the removal is refused after the addition went through, the request still reports the failure', async () => {
  const c = useClient({ messages: [message(7)], removeResult: false })
  const res = await setFlags(7, { folder: 'INBOX', add: ['\\Flagged'], remove: ['\\Seen'] })
  assert.equal(res.status, 500)
  assert.ok(res.body.error)
  assert.ok(names(c).includes('messageFlagsAdd'), 'the first half was applied; the error tells the UI to re-sync')
  assert.ok(!names(c).includes('logout'))
})

test('a folder that is not a string is rejected before the server is touched', async () => {
  const c = useClient({ messages: [message(7)] })
  for (const folder of [['INBOX', 'Sent'], { a: 1 }, 5, '']) {
    const res = await setFlags(7, { folder, add: ['\\Seen'] })
    assert.equal(res.status, 400, JSON.stringify(folder))
  }
  assert.deepEqual(names(c), [])
})

test('a request that changes nothing is a success and sends nothing to the server', async () => {
  const c = useClient({ messages: [message(7)] })
  const res = await setFlags(7, { folder: 'INBOX', add: [], remove: [] })
  assert.equal(res.status, 200)
  assert.ok(!names(c).includes('messageFlagsAdd'))
  assert.ok(!names(c).includes('messageFlagsRemove'))
})

test('a refused flag change (ImapFlow answers false) is an error, not success, and keeps the connection', async () => {
  const c = useClient({ messages: [message(7)], addResult: false })
  const res = await setFlags(7, { folder: 'INBOX', add: ['\\Flagged'], remove: [] })
  assert.equal(res.status, 500)
  assert.ok(res.body.error, 'the UI needs a message to show')
  assert.ok(!names(c).includes('logout'), 'a refused change is not a broken connection')
  assert.ok(names(c).includes('release'))
})

test('flag requests that are not a UID plus arrays of plain flag names are rejected before the server is touched', async () => {
  const c = useClient({ messages: [message(7)] })
  const bad = [
    [7.5, { add: ['\\Seen'] }],
    ['abc', { add: ['\\Seen'] }],
    [0, { add: ['\\Seen'] }],
    [7, { add: '\\Seen' }],
    [7, { add: [1] }],
    [7, { add: ['\\Seen) (X'] }],
    [7, { add: ['has space'] }],
    [7, { remove: [{}] }],
    [7, { add: Array.from({ length: 33 }, (_, i) => `$f${i}`) }]
  ]
  for (const [id, body] of bad) {
    const res = await setFlags(id, { folder: 'INBOX', ...body })
    assert.equal(res.status, 400, JSON.stringify([id, body]))
  }
  assert.deepEqual(names(c), [], 'nothing reached the IMAP client')
})

test('opening an unread message marks it \\Seen through messageFlagsAdd', async () => {
  const c = useClient({ messages: [message(5, { flags: [] })] })
  const res = await getMessage(5)
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'messageFlagsAdd').slice(1), [5, ['\\Seen'], { uid: true }])
  assert.ok(!names(c).includes('logout'))
})

test('opening a message another client deleted is a 404 that keeps the connection and releases the lock', async () => {
  const c = useClient({ messages: [message(7)] })
  const res = await getMessage(8)
  assert.equal(res.status, 404)
  assert.equal(res.body.error, 'message_not_found')
  assert.ok(!names(c).includes('logout'), 'a missing message is not a broken connection')
  assert.ok(names(c).includes('release'))
})

test('opening a message fetches it by UID, not by a sequence number from a 1:* scan', async () => {
  const c = useClient({ messages: [message(7), message(9)] })
  const res = await getMessage(9)
  assert.equal(res.status, 200)
  assert.equal(res.body.id, '9')
  assert.deepEqual(find(c, 'fetchOne').slice(1, 2), ['9'])
  assert.equal(find(c, 'fetchOne')[3]?.uid, true)
})

test('a draft keeps its Bcc when reopened: the envelope Bcc is returned', async () => {
  const m = message(5, { flags: ['\\Seen', '\\Draft'] })
  m.envelope.bcc = [{ address: 'hidden@example.test' }]
  useClient({ messages: [m] })
  const res = await getMessage(5)
  assert.deepEqual(res.body.bcc, ['hidden@example.test'])
})

test('opening a message that is already read does not touch its flags', async () => {
  const c = useClient({ messages: [message(5, { flags: ['\\Seen'] })] })
  const res = await getMessage(5)
  assert.equal(res.status, 200)
  assert.ok(!names(c).includes('messageFlagsAdd'))
})

test('the message and list responses carry the flags the server reported (a Set)', async () => {
  useClient({ messages: [message(5, { flags: ['\\Seen', '\\Flagged'] }), message(6, { flags: [] })] })
  const detail = await getMessage(5)
  assert.deepEqual(detail.body.flags, ['\\Seen', '\\Flagged'])
  const list = await fetch(`${base}/api/messages?folder=INBOX`, { headers: authed })
  const { messages } = await list.json()
  const byId = Object.fromEntries(messages.map((m) => [m.id, m.flags]))
  assert.deepEqual(byId['5'], ['\\Seen', '\\Flagged'])
  assert.deepEqual(byId['6'], [])
})

test('opening a message that was deleted on the server is a 404 that keeps the connection', async () => {
  const c = useClient({ messages: [message(5)] })
  const res = await getMessage(9)
  assert.equal(res.status, 404)
  assert.equal(res.body.error, 'message_not_found')
  assert.ok(!names(c).includes('logout'), 'a missing message must not drop the shared IMAP connection')
  assert.ok(names(c).includes('release'), 'the mailbox lock is released')
})

test('a message is fetched by UID without listing every UID in the mailbox', async () => {
  const c = useClient({ messages: [message(5), message(6)] })
  const res = await getMessage(6)
  assert.equal(res.status, 200)
  assert.equal(res.body.subject, 'Subject 6')
  assert.ok(!names(c).includes('fetch'), 'no FETCH 1:* to map UIDs to sequence numbers')
  assert.equal(find(c, 'fetchOne')[3]?.uid, true)
})

test('a bad message id is rejected with 400 before the server is touched', async () => {
  const c = useClient({ messages: [message(5)] })
  for (const id of ['abc', '0', '5.5']) assert.equal((await getMessage(id)).status, 400, id)
  assert.deepEqual(names(c), [])
})

test('the opened message reports \\Seen once it has been marked read', async () => {
  useClient({ messages: [message(5, { flags: [] })] })
  const res = await getMessage(5)
  assert.deepEqual(res.body.flags, ['\\Seen'])
})

test('a read-only mailbox that refuses \\Seen still opens the message, reported unread', async () => {
  useClient({ messages: [message(5, { flags: [] })], addResult: false })
  const res = await getMessage(5)
  assert.equal(res.status, 200)
  assert.equal(res.body.subject, 'Subject 5')
  assert.deepEqual(res.body.flags, [])
})

test('a STORE that throws (NO [READ-ONLY]) does not fail opening the message', async () => {
  const c = useClient({ messages: [message(5, { flags: [] })] })
  c.messageFlagsAdd = async () => { throw new Error('NO [READ-ONLY] Mailbox is read-only') }
  const res = await getMessage(5)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.flags, [])
  assert.ok(!names(c).includes('logout'))
})

const MIXED = crlf([
  'From: Alice <alice@example.test>',
  'Subject: files',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'see attached',
  '--b1',
  'Content-Type: application/pdf; name="report.pdf"',
  'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('%PDF-1.4 first').toString('base64'),
  '--b1',
  'Content-Type: application/octet-stream',
  "Content-Disposition: attachment; filename*=UTF-8''%C3%BCber.bin",
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from([0, 1, 2, 255, 254]).toString('base64'),
  '--b1--',
  ''
])

async function download(id, attachmentId, { query = 'folder=INBOX', headers = authed } = {}) {
  const res = await fetch(`${base}/api/message/${id}/attachment/${attachmentId}?${query}`, { headers })
  const bytes = Buffer.from(await res.arrayBuffer())
  return { status: res.status, headers: res.headers, bytes, text: () => bytes.toString('utf-8') }
}

test('the message lists its attachments by index id, not by file name', async () => {
  useClient({ messages: [message(7, { source: MIXED })] })
  const res = await getMessage(7)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.attachments.map((a) => [a.id, a.filename, a.size]), [
    ['0', 'report.pdf', 14],
    ['1', 'über.bin', 5]
  ])
})

test('an attachment downloads as its exact bytes, with a download header and hardening headers', async () => {
  const c = useClient({ messages: [message(7, { source: MIXED })] })
  const pdf = await download(7, '0')
  assert.equal(pdf.status, 200)
  assert.equal(pdf.text(), '%PDF-1.4 first')
  assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  assert.equal(pdf.headers.get('content-disposition'), 'attachment; filename="report.pdf"')
  assert.equal(pdf.headers.get('content-length'), '14')
  assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff')
  assert.match(pdf.headers.get('content-security-policy'), /^sandbox\b/)
  assert.match(pdf.headers.get('cache-control'), /no-store/)
  assert.deepEqual(find(c, 'fetchOne').slice(1), [7, { source: true }, { uid: true }])
  assert.ok(names(c).includes('release'), 'the mailbox lock is released')
  assert.ok(!names(c).includes('logout'))

  const bin = await download(7, '1')
  assert.deepEqual([...bin.bytes], [0, 1, 2, 255, 254])
  assert.equal(bin.headers.get('content-type'), 'application/octet-stream')
  assert.match(bin.headers.get('content-disposition'), /filename\*=UTF-8''%C3%BCber\.bin/)
  assert.doesNotMatch(bin.headers.get('content-disposition'), /filename="[^"]*%/)
})

test('a file name that decodes to CR/LF cannot break the response or inject a header', async () => {
  const evil = crlf([
    'Content-Type: multipart/mixed; boundary="b"', '',
    '--b', 'Content-Type: text/plain',
    "Content-Disposition: attachment; filename*=UTF-8''x%0D%0ASet-Cookie%3A%20a%3Db.txt", '', 'body',
    '--b--', ''
  ])
  const parsed = await (await import('./lib/attachments.js')).parseMessageSource(evil)
  assert.match(parsed.attachments[0].filename, /\r\n/, 'the fixture must really contain CR/LF')
  useClient({ messages: [message(7, { source: evil })] })
  const res = await download(7, '0')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('set-cookie'), null)
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="xSet-Cookie: a=b.txt"')
  assert.equal(res.text(), 'body')
})

test('an HTML attachment is only ever offered as a download, with nosniff', async () => {
  const odd = crlf([
    'Content-Type: multipart/mixed; boundary="b"', '',
    '--b', 'Content-Type: text/html; charset=utf-8', 'Content-Disposition: attachment; filename="page.html"', '', '<script>1</script>',
    '--b--', ''
  ])
  useClient({ messages: [message(7, { source: odd })] })
  const res = await download(7, '0')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /^text\/html\b/)
  assert.match(res.headers.get('content-disposition'), /^attachment;/)
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
})

test('an unknown attachment, including an old file-name style id, is a 404 that keeps the connection', async () => {
  const c = useClient({ messages: [message(7, { source: MIXED })] })
  for (const id of ['2', '99', 'report.pdf', '-1', '01']) {
    const res = await download(7, id)
    assert.equal(res.status, 404, id)
    assert.equal(JSON.parse(res.text()).error, 'attachment_not_found', id)
  }
  assert.ok(!names(c).includes('logout'), 'not finding an attachment is not a broken connection')
})

test('an unknown message is a 404 that keeps the connection and releases the lock', async () => {
  const c = useClient({ messages: [message(7, { source: MIXED })] })
  const res = await download(8, '0')
  assert.equal(res.status, 404)
  assert.equal(JSON.parse(res.text()).error, 'message_not_found')
  assert.ok(!names(c).includes('logout'))
  assert.ok(names(c).includes('release'))
})

test('a bad message id or folder is rejected before the server is touched', async () => {
  const c = useClient({ messages: [message(7, { source: MIXED })] })
  for (const id of ['abc', '0', '7.5', '-7']) {
    assert.equal((await download(id, '0')).status, 400, id)
  }
  assert.equal((await download(7, '0', { query: 'folder=A&folder=B' })).status, 400)
  assert.deepEqual(names(c), [])
})

test('an attachment download needs the token header; the token in the URL no longer works', async () => {
  useClient({ messages: [message(7, { source: MIXED })] })
  assert.equal((await download(7, '0', { headers: {} })).status, 401)
  const viaUrl = await download(7, '0', { query: `folder=INBOX&token=${TOKEN}`, headers: { 'x-account': EMAIL } })
  assert.equal(viaUrl.status, 401)
})

test('a message body in another charset is decoded from the bytes, not from a UTF-8 string of them', async () => {
  const latin1 = Buffer.concat([
    Buffer.from('From: a@example.test\r\nSubject: caf\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'),
    Buffer.from([0x63, 0x61, 0x66, 0xe9]),
    Buffer.from('\r\n')
  ])
  useClient({ messages: [message(7, { source: latin1, flags: ['\\Seen'] })] })
  const res = await getMessage(7)
  assert.equal(res.status, 200)
  assert.equal(res.body.body.trim(), 'café')
})

test('the list shows a paperclip from the real ImapFlow body structure, with no download id', async () => {
  useClient({ messages: [
    message(1, { bodyStructure: structures.mixed }),
    message(2, { bodyStructure: structures.alternative }),
    message(3, { bodyStructure: structures.plain })
  ] })
  const res = await fetch(`${base}/api/messages?folder=INBOX`, { headers: authed })
  const { messages } = await res.json()
  const byId = Object.fromEntries(messages.map((m) => [m.id, m]))
  assert.equal(byId['1'].hasAttachment, true)
  assert.equal(byId['1'].attachmentCount, 3)
  assert.deepEqual(byId['1'].attachments.map((a) => a.filename), ['report.pdf', 'logo.png', 'fwd.eml'])
  for (const a of byId['1'].attachments) assert.equal('id' in a, false)
  assert.equal(byId['2'].hasAttachment, false)
  assert.equal(byId['3'].attachmentCount, 0)
})

function mailbox(p, delimiter, { flags = [], specialUse } = {}) {
  const parts = p.split(delimiter)
  return {
    path: p,
    name: parts[parts.length - 1],
    delimiter,
    flags: new Set(flags),
    parentPath: p.includes(delimiter) ? p.slice(0, p.lastIndexOf(delimiter)) : '',
    parent: parts,
    specialUse
  }
}

test('an empty folder is rejected with a 400 before IMAP is asked to SELECT ""', async () => {
  const c = useClient({ messages: [message(7)] })
  const requests = [
    ['GET', '/api/messages?folder='],
    ['GET', '/api/messages?folder=%20'],
    ['GET', '/api/messages?folder=a&folder=b'],
    ['GET', '/api/message/7?folder='],
    ['GET', '/api/search?q=x&folder='],
    ['DELETE', '/api/message/7?folder='],
  ]
  for (const [method, url] of requests) {
    const res = await fetch(`${base}${url}`, { method, headers: authed })
    assert.equal(res.status, 400, `${method} ${url}`)
    assert.match((await res.json()).error, /folder/i)
  }
  for (const body of [{ from: '', to: 'Archive' }, { from: 'INBOX', to: '' }, { from: 'INBOX', to: ['a'] }]) {
    const res = await fetch(`${base}/api/message/7/move`, { method: 'POST', headers: json, body: JSON.stringify(body) })
    assert.equal(res.status, 400, JSON.stringify(body))
  }
  assert.deepEqual(names(c), [], 'nothing reached the IMAP client')
})

test('a missing folder still means INBOX', async () => {
  const c = useClient({ messages: [message(7)] })
  const res = await fetch(`${base}/api/messages`, { headers: authed })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'lock'), ['lock', 'INBOX'])
})

test('a folder name with "#", "&" or "+" reaches IMAP intact when encoded', async () => {
  const c = useClient({ messages: [message(7)] })
  const res = await fetch(`${base}/api/messages?folder=${encodeURIComponent('#1 R&D+x')}`, { headers: authed })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'lock'), ['lock', '#1 R&D+x'])
})

test('the folder list carries the real parent path, delimiter and \\Noselect for "/" and "." servers', async () => {
  useClient({
    mailboxes: [
      mailbox('INBOX', '.', { specialUse: '\\Inbox' }),
      mailbox('INBOX.Projects', '.', { flags: ['\\Noselect', '\\HasChildren'] }),
      mailbox('INBOX.Projects.2026', '.'),
      mailbox('2026/Projects/2026', '/'),
    ]
  })
  const res = await fetch(`${base}/api/folders`, { headers: authed })
  assert.equal(res.status, 200)
  const { folders } = await res.json()
  const byId = Object.fromEntries(folders.map((f) => [f.id, f]))
  assert.equal(byId['INBOX'].parentId, null)
  assert.equal(byId['INBOX.Projects'].parentId, 'INBOX')
  assert.equal(byId['INBOX.Projects'].delimiter, '.')
  assert.equal(byId['INBOX.Projects'].noselect, true)
  assert.equal(byId['INBOX.Projects.2026'].parentId, 'INBOX.Projects')
  assert.equal(byId['INBOX.Projects.2026'].noselect, false)
  assert.equal(byId['2026/Projects/2026'].parentId, '2026/Projects')
  assert.equal(byId['2026/Projects/2026'].name, '2026')
})

test('the folder list carries every mailbox\'s real unread and total count from STATUS', async () => {
  const c = useClient({
    mailboxes: [
      { ...mailbox('INBOX', '/'), status: { path: 'INBOX', messages: 5, unseen: 2 } },
      { ...mailbox('Projects', '/', { flags: ['\\Noselect'] }) },
      { ...mailbox('Projects/Q1', '/'), status: { path: 'Projects/Q1', messages: 1, unseen: 0 } },
      { ...mailbox('Broken', '/'), status: { error: new Error('NO') } }
    ]
  })
  const res = await fetch(`${base}/api/folders`, { headers: authed })
  const { folders } = await res.json()
  const byId = Object.fromEntries(folders.map((f) => [f.id, f]))
  assert.deepEqual(find(c, 'list')[1], { statusQuery: { messages: true, unseen: true } })
  assert.equal(byId['INBOX'].unseen, 2)
  assert.equal(byId['INBOX'].exists, 5)
  assert.equal(byId['Projects/Q1'].unseen, 0)
  assert.equal(byId['Projects'].unseen, undefined)
  assert.equal(byId['Broken'].unseen, undefined)
})

test('a new subfolder is created with the parent\'s delimiter, not a hard-coded "/"', async () => {
  const c = useClient({ mailboxes: [mailbox('INBOX', '.'), mailbox('INBOX.Projects', '.')] })
  const res = await fetch(`${base}/api/folder`, {
    method: 'POST', headers: json, body: JSON.stringify({ name: '2026', parentId: 'INBOX.Projects' })
  })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'mailboxCreate'), ['mailboxCreate', 'INBOX.Projects.2026'])
  assert.equal((await res.json()).path, 'INBOX.Projects.2026')
})

test('deleting a folder deletes its subfolders first, deepest first ("/" and ".")', async () => {
  for (const d of ['/', '.']) {
    const j = (...p) => p.join(d)
    const c = useClient({
      mailboxes: [
        mailbox('INBOX', d), mailbox(j('Tree'), d), mailbox(j('Tree', 'A'), d),
        mailbox(j('Tree', 'A', 'Deep'), d), mailbox(j('Tree', 'B'), d), mailbox(j('Treehouse'), d)
      ]
    })
    const res = await fetch(`${base}/api/folder?path=${encodeURIComponent('Tree')}`, { method: 'DELETE', headers: authed })
    assert.equal(res.status, 200, d)
    const deleted = c.calls.filter((x) => x[0] === 'mailboxDelete').map((x) => x[1])
    assert.deepEqual(deleted, [j('Tree', 'A', 'Deep'), j('Tree', 'B'), j('Tree', 'A'), 'Tree'], d)
  }
})

test('a folder the server refuses to delete answers 500 with the server text, without dropping the connection', async () => {
  const c = useClient({ mailboxes: [mailbox('INBOX', '/'), mailbox('Keep', '/')], refuse: { delete: 'Permission denied' } })
  const res = await fetch(`${base}/api/folder?path=Keep`, { method: 'DELETE', headers: authed })
  assert.equal(res.status, 500)
  assert.match((await res.json()).error, /Permission denied/)
  assert.equal(c.calls.filter((x) => x[0] === 'mailboxDelete').length, 1, 'a refusal is not retried')
  assert.ok(!names(c).includes('logout'))
})

test('INBOX and a blank path cannot be deleted', async () => {
  const c = useClient({ mailboxes: [mailbox('INBOX', '/')] })
  for (const q of ['path=INBOX', 'path=', 'path=%20', '']) {
    const res = await fetch(`${base}/api/folder?${q}`, { method: 'DELETE', headers: authed })
    assert.equal(res.status, 400, q)
  }
  assert.deepEqual(names(c), [])
})

test('renaming by name keeps the folder under its parent with the server delimiter', async () => {
  const c = useClient({ mailboxes: [mailbox('INBOX', '.'), mailbox('INBOX.Old', '.'), mailbox('INBOX.Old.Child', '.')] })
  let res = await fetch(`${base}/api/folder/rename`, {
    method: 'POST', headers: json, body: JSON.stringify({ from: 'INBOX.Old.Child', name: 'Kid' })
  })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'mailboxRename'), ['mailboxRename', 'INBOX.Old.Child', 'INBOX.Old.Kid'])
  assert.equal((await res.json()).path, 'INBOX.Old.Kid')

  const c2 = useClient({ mailboxes: [mailbox('Old', '/'), mailbox('Old/Child', '/')] })
  res = await fetch(`${base}/api/folder/rename`, {
    method: 'POST', headers: json, body: JSON.stringify({ from: 'Old', name: 'New' })
  })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c2, 'mailboxRename'), ['mailboxRename', 'Old', 'New'])
})

test('listing a mailbox the pooled connection already had open still shows mail that arrived since', async () => {
  const c = useClient({ messages: [message(1)], arriving: [message(2, { subject: 'Arrived later' })] })
  const res = await fetch(`${base}/api/messages?folder=INBOX`, { headers: authed })
  assert.equal(res.status, 200)
  const { messages } = await res.json()
  assert.deepEqual(messages.map((m) => m.subject).sort(), ['Arrived later', 'Subject 1'])
  assert.equal(names(c).filter((n) => n === 'noop').length, 1, 'one NOOP per request')
  assert.ok(names(c).indexOf('noop') < names(c).indexOf('fetch'), 'NOOP before the FETCH range is computed')
})

test("the folder list carries each folder's unread and total count (LIST-STATUS)", async () => {
  const inbox = { ...mailbox('INBOX', '/'), status: { path: 'INBOX', messages: 5, unseen: 2 } }
  const work = { ...mailbox('Work', '/'), status: { path: 'Work', messages: 3, unseen: 0 } }
  const c = useClient({ mailboxes: [inbox, work] })
  const res = await fetch(`${base}/api/folders`, { headers: authed })
  const { folders } = await res.json()
  assert.deepEqual(find(c, 'list')[1], { statusQuery: { messages: true, unseen: true } })
  assert.equal(folders[0].unseen, 2)
  assert.equal(folders[0].exists, 5)
  assert.equal(folders[1].unseen, 0)
})

test('search looks in subject, sender, recipients and body, not only the subject', async () => {
  const c = useClient({ messages: [message(3, { subject: 'Lunch?' })], searchResult: [3] })
  const res = await fetch(`${base}/api/search?q=${encodeURIComponent('pineapple')}&folder=${encodeURIComponent('# Archive')}`, { headers: authed })
  assert.equal(res.status, 200)
  assert.deepEqual(find(c, 'lock'), ['lock', '# Archive'])
  const [, query, opts] = find(c, 'search')
  assert.deepEqual(query, { or: [{ subject: 'pineapple' }, { from: 'pineapple' }, { to: 'pineapple' }, { body: 'pineapple' }] })
  assert.deepEqual(opts, { uid: true })
  assert.deepEqual((await res.json()).messages.map((m) => m.subject), ['Lunch?'])
})

test('search returns the newest matches when there are more than the limit', async () => {
  const msgs = [1, 2, 3, 4, 5].map((uid) => message(uid))
  const c = useClient({ messages: msgs, searchResult: [5, 1, 3, 2, 4] })
  const res = await fetch(`${base}/api/search?q=x&limit=2`, { headers: authed })
  const body = await res.json()
  assert.deepEqual(find(c, 'fetch')[1], [4, 5])
  assert.equal(body.total, 5)
})

test('a failed search (ImapFlow answers false) is an empty result, not a fetch of UID "false"', async () => {
  const c = useClient({ messages: [message(1)], searchResult: false })
  const res = await fetch(`${base}/api/search?q=x`, { headers: authed })
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).messages, [])
  assert.equal(find(c, 'fetch'), undefined)
})

test('the list pages through a large folder: offset skips what is already shown, total tells the size', async () => {
  const listFetch = (cl) => cl.calls.find((x) => x[0] === 'fetch' && !String(x[1]).endsWith('*'))
  const c = useClient({ messages: Array.from({ length: 300 }, (_, i) => message(i + 1)) })
  let res = await fetch(`${base}/api/messages?folder=INBOX&limit=50`, { headers: authed })
  assert.equal((await res.json()).total, 300)
  assert.equal(listFetch(c)[1], '251:300')
  c.calls.length = 0
  res = await fetch(`${base}/api/messages?folder=INBOX&limit=50&offset=250`, { headers: authed })
  assert.equal(listFetch(c)[1], '1:50')
  c.calls.length = 0
  res = await fetch(`${base}/api/messages?folder=INBOX&limit=50&offset=300`, { headers: authed })
  assert.deepEqual((await res.json()).messages, [])
  assert.equal(listFetch(c), undefined)
})

test('the folder list refreshes the selected mailbox (NOOP) before LIST-STATUS, so new mail is counted', async () => {
  const c = useClient({ mailboxes: [{ ...mailbox('INBOX', '/'), status: { path: 'INBOX', messages: 1, unseen: 1 } }] })
  const res = await fetch(`${base}/api/folders`, { headers: authed })
  assert.equal(res.status, 200)
  assert.equal(names(c).filter((n) => n === 'noop').length, 1, 'one NOOP (the pool\'s) per request')
  assert.ok(names(c).indexOf('noop') < names(c).indexOf('list'), 'NOOP before LIST')
})

const RECEIVED = crlf([
  'Received: from relay.example.test (relay.example.test [192.0.2.7])',
  '\tby mx.example.test with ESMTPS id 4abc; Tue, 08 Dec 2026 10:00:01 +0000',
  'Received: from unknown (HELO spammer.invalid) (198.51.100.9)',
  '\tby relay.example.test; Tue, 08 Dec 2026 09:59:58 +0000',
  'From: Win <prize@spammer.invalid>',
  'Subject: =?UTF-8?B?R2V3aW5uIQ==?=',
  'Content-Type: text/plain',
  '',
  'body that must not be sent'
])
async function rawHeaders(id, query = 'folder=INBOX') {
  const res = await fetch(`${base}/api/message/${id}/headers?${query}`, { headers: authed })
  return { status: res.status, type: res.headers.get('content-type'), body: await res.json() }
}

test('GET /message/:id/headers: the raw header block as it came, unfolded nothing, without the body, and the mail stays unread', async () => {
  const c = useClient({ messages: [message(7, { source: RECEIVED })] })
  const res = await rawHeaders(7)
  assert.equal(res.status, 200)
  assert.match(res.type, /^application\/json/)
  assert.ok(res.body.headers.startsWith('Received: from relay.example.test (relay.example.test [192.0.2.7])\r\n\tby mx.example.test'))
  assert.match(res.body.headers, /Subject: =\?UTF-8\?B\?R2V3aW5uIQ==\?=/)
  assert.doesNotMatch(res.body.headers, /body that must not be sent/)
  assert.deepEqual(find(c, 'fetchOne').slice(1), ['7', { headers: true }, { uid: true }])
  assert.ok(!names(c).includes('messageFlagsAdd'), 'reading the headers must not mark the mail as read')
  assert.ok(names(c).includes('release'))
})

test('GET /message/:id/headers: unknown message 404, bad id or folder 400, nothing fetched for those', async () => {
  let c = useClient({ messages: [message(7)] })
  assert.equal((await rawHeaders(8)).status, 404)
  c = useClient({ messages: [message(7)] })
  assert.equal((await rawHeaders('x7')).status, 400)
  assert.equal((await rawHeaders(7, 'folder=')).status, 400)
  assert.ok(!names(c).includes('fetchOne'))
})


test('GET /message/:id/headers: a giant header block is cut at 256 KiB and says so', async () => {
  const huge = crlf(['X-Pad: ' + 'a'.repeat(300 * 1024), 'Subject: big', '', 'body'])
  useClient({ messages: [message(7, { source: huge })] })
  const res = await rawHeaders(7)
  assert.equal(res.status, 200)
  assert.equal(res.body.truncated, true)
  assert.equal(Buffer.byteLength(res.body.headers), 256 * 1024)
  useClient({ messages: [message(7, { source: RECEIVED })] })
  assert.equal((await rawHeaders(7)).body.truncated, false)
})

test('GET /message/:id carries the List-Unsubscribe choices, or null for a mail without them', async () => {
  const newsletter = crlf([
    'From: News <news@news.example.test>',
    'Subject: Weekly',
    'List-Unsubscribe: <mailto:leave@news.example.test?subject=stop>, <https://news.example.test/u/42>',
    'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    'Content-Type: text/plain',
    '',
    'hello'
  ])
  useClient({ messages: [message(7, { source: newsletter }), message(8)] })
  const res = await getMessage(7)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.unsubscribe, {
    url: 'https://news.example.test/u/42',
    mailto: { to: 'leave@news.example.test', subject: 'stop', body: '' },
    oneClick: true,
  })
  assert.equal((await getMessage(8)).body.unsubscribe, null)
})

test('GET /message/:id carries the topmost Authentication-Results and the receiving host, or null without the header', async () => {
  const signed = crlf([
    'Received: from mx.mail.example.test by imap.mail.example.test with LMTP',
    'Authentication-Results: mx.mail.example.test; spf=pass smtp.mailfrom=shop.example.test; dkim=pass header.d=shop.example.test; dmarc=pass header.from=shop.example.test',
    'Authentication-Results: forged.example.test; dmarc=fail',
    'From: Shop <news@shop.example.test>',
    'Subject: Order',
    'Content-Type: text/plain',
    '',
    'hello'
  ])
  useClient({ messages: [message(7, { source: signed }), message(8)] })
  const res = await getMessage(7)
  assert.equal(res.status, 200)
  assert.deepEqual(res.body.auth, {
    authservId: 'mx.mail.example.test',
    receivedBy: 'imap.mail.example.test',
    spf: 'pass',
    dkim: [{ result: 'pass', domain: 'shop.example.test' }],
    dmarc: 'pass'
  })
  assert.equal((await getMessage(8)).body.auth, null)
})

test('GET /message/:id carries a calendar invitation read for this account, or null', async () => {
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:plan-7@example.test', 'SEQUENCE:0',
    'DTSTAMP:20261208T090000Z', 'DTSTART:20261215T090000Z', 'DTEND:20261215T100000Z', 'SUMMARY:Planning',
    'ORGANIZER;CN=Max:mailto:max@example.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${EMAIL}`,
    'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n')
  const source = crlf([
    'From: Max <max@example.test>', `To: ${EMAIL}`, 'Subject: Invitation: Planning', 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="b"', '',
    '--b', 'Content-Type: text/plain', '', 'You are invited.',
    '--b', 'Content-Type: text/calendar; charset=utf-8; method=REQUEST', '', ics,
    '--b--', ''
  ])
  useClient({ messages: [message(7, { source }), message(8)] })
  const res = await getMessage(7)
  assert.equal(res.status, 200)
  assert.equal(res.body.invitation.method, 'REQUEST')
  assert.equal(res.body.invitation.uid, 'plan-7@example.test')
  assert.equal(res.body.invitation.summary, 'Planning')
  assert.deepEqual(res.body.invitation.own, { address: EMAIL.toLowerCase(), partstat: 'NEEDS-ACTION' })
  assert.equal((await getMessage(8)).body.invitation, null)
})

test('invitation routes refuse what they cannot do, without touching mail or calendar', async () => {
  const ics = [
    'BEGIN:VCALENDAR', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:plan-8@example.test', 'DTSTART:20261215T090000Z', 'SUMMARY:Planning',
    'ORGANIZER:mailto:max@example.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${EMAIL}`, 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n')
  const source = crlf(['From: max@example.test', 'Subject: Invite', 'MIME-Version: 1.0', 'Content-Type: text/calendar; method=REQUEST', '', ics])
  useClient({ messages: [message(7, { source }), message(8)] })
  const post = (path, body) => fetch(`${base}/api/message/${path}`, { method: 'POST', headers: json, body: JSON.stringify(body || {}) })
  const reply = await post('7/invitation/reply?folder=INBOX', { partstat: 'MAYBE' })
  assert.equal(reply.status, 400)
  assert.match((await reply.json()).error, /partstat/)
  assert.equal((await post('7/invitation/reply?folder=INBOX', {})).status, 400)
  const none = await fetch(`${base}/api/message/8/invitation?folder=INBOX`, { headers: authed })
  assert.equal(none.status, 404)
  assert.equal((await none.json()).error, 'no_invitation')
  const add = await post('7/invitation/add?folder=INBOX&calendar=work')
  assert.equal(add.status, 400)
  assert.equal((await add.json()).code, 'no_calendar')
  assert.equal((await fetch(`${base}/api/message/7/invitation?folder=INBOX&calendar=a&calendar=b`, { headers: authed })).status, 400)
  const read = await fetch(`${base}/api/message/7/invitation?folder=INBOX`, { headers: authed })
  assert.equal(read.status, 200)
  assert.deepEqual(Object.keys(await read.json()).sort(), ['calendar', 'invitation', 'stored'])
})

test('a message the server reports twice in one list answer is listed once', async () => {
  const m = (uid) => message(uid, { bodyStructure: structures.mixed })
  useClient({ messages: [m(1), m(2), m(2), m(3)] })
  const res = await fetch(`${base}/api/messages?folder=INBOX`, { headers: authed })
  const body = await res.json()
  assert.deepEqual(body.messages.map((x) => x.id).sort(), ['1', '2', '3'])
})

test('search rows carry the preview and the attachment mark, like the list rows', async () => {
  const bodyStructure = {
    type: 'multipart/mixed',
    childNodes: [
      { part: '1', type: 'text/plain', parameters: { charset: 'utf-8' }, encoding: '7bit' },
      { part: '2', type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'plan.pdf' }, size: 10 }
    ]
  }
  const found = { ...message(3, { bodyStructure }), bodyParts: new Map([['1', Buffer.from('Meet at the harbour.')]]) }
  useClient({ messages: [found], searchResult: [3] })
  const res = await fetch(`${base}/api/search?q=harbour`, { headers: authed })
  const [row] = (await res.json()).messages
  assert.equal(row.snippet, 'Meet at the harbour.')
  assert.equal(row.hasAttachment, true)
  assert.equal(row.attachments[0].filename, 'plan.pdf')
})
