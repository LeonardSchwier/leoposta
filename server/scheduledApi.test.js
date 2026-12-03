// Scheduled mail and recipients the SMTP server refuses (review 2026-11-21
// "still open" items): scheduled ids are random UUIDs, not Date.now();
// GET /api/scheduled lists the requesting account's mail as summaries (no
// bodies, no attachments), GET /api/scheduled/:id has the whole mail for
// editing; a sent mail keeps no body in scheduled.json and old sent entries
// are pruned; a recipient the server refuses is reported, for an immediate
// send and on the scheduled entry.
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SMTPServer } from 'smtp-server'

const TOKEN = 'scheduled-api-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-schedapi-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state, SCHEDULED_FILE } = await import('./lib/state.js')
const { processScheduledMessages, sendScheduledMessage, pruneScheduled, SENT_KEEP_MS } = await import('./routes/send.js')

const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json' }
const as = (email) => ({ ...H, 'x-account': email })
const ERIKA = 'erika@example.test'
const MAX = 'max@example.test'
let server, base, smtp
const received = []

before(async () => {
  smtp = new SMTPServer({
    secure: false, authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(_a, _s, cb) { cb(null, { user: 'x' }) },
    // nobody@ is refused like a mailbox that does not exist.
    onRcptTo(addr, _s, cb) {
      if (addr.address.startsWith('nobody@')) return cb(Object.assign(new Error('5.1.1 No such user'), { responseCode: 550 }))
      cb()
    },
    onData(stream, session, cb) {
      stream.resume()
      stream.on('end', () => { received.push(session.envelope.rcptTo.map((r) => r.address)); cb() })
    }
  })
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r))
  const smtpPort = smtp.server.address().port
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  for (const email of [ERIKA, MAX]) {
    const r = await fetch(`${base}/api/accounts`, { method: 'POST', headers: H, body: JSON.stringify({
      email, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, imapPass: 'x',
      smtpHost: '127.0.0.1', smtpPort, smtpTls: false, smtpPass: 'x'
    }) })
    assert.equal(r.status, 200)
  }
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => smtp.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => { state.scheduledMessages = []; received.length = 0 })

const later = () => new Date(Date.now() + 3_600_000).toISOString()
const attachment = { filename: 'plan.txt', content: Buffer.from('Plan').toString('base64'), contentType: 'text/plain' }
const schedule = (email, extra = {}) => fetch(`${base}/api/send`, {
  method: 'POST', headers: as(email),
  body: JSON.stringify({ to: ['anna@example.test'], subject: 'Später', body: 'Langer Text', scheduled: later(), attachments: [attachment], ...extra })
})
const tick = () => new Promise((r) => setTimeout(r, 30))

test('scheduled mail gets a random UUID id: two in the same millisecond do not collide', async () => {
  const realNow = Date.now
  Date.now = () => 1_800_000_000_000
  try {
    assert.equal((await schedule(ERIKA)).status, 200)
    assert.equal((await schedule(ERIKA)).status, 200)
  } finally { Date.now = realNow }
  const ids = state.scheduledMessages.map((m) => m.id)
  assert.equal(new Set(ids).size, 2)
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('GET /api/scheduled: only the requesting account\'s mail, as summaries without body or attachments', async () => {
  await schedule(ERIKA, { subject: 'Erikas' })
  await schedule(MAX, { subject: 'Max\'' })
  const list = (await (await fetch(`${base}/api/scheduled`, { headers: as(ERIKA) })).json()).messages
  assert.deepEqual(list.map((m) => m.subject), ['Erikas'])
  const [m] = list
  assert.deepEqual(Object.keys(m).sort(), ['accountId', 'attachmentCount', 'attempts', 'bcc', 'cc', 'id', 'lastError', 'nextAttemptAt', 'rejected', 'scheduled', 'sentAt', 'status', 'subject', 'to'].sort())
  assert.equal(m.attachmentCount, 1)
  assert.equal(m.status, 'pending')
  for (const heavy of ['text', 'html', 'attachments']) assert.equal(heavy in m, false, heavy)
})

test('GET /api/scheduled/:id: the whole mail of this account (for editing); another account\'s or an unknown id is 404', async () => {
  await schedule(ERIKA, { subject: 'Ganz', cc: ['cc@example.test'], bcc: ['bcc@example.test'] })
  const id = state.scheduledMessages[0].id
  const full = await (await fetch(`${base}/api/scheduled/${id}`, { headers: as(ERIKA) })).json()
  assert.equal(full.subject, 'Ganz')
  assert.equal(full.text, 'Langer Text')
  assert.equal(full.bcc, 'bcc@example.test')
  assert.deepEqual(full.attachments.map((a) => a.filename), ['plan.txt'])
  assert.equal(full.attachments[0].content, attachment.content)
  assert.equal((await fetch(`${base}/api/scheduled/${id}`, { headers: as(MAX) })).status, 404)
  assert.equal((await fetch(`${base}/api/scheduled/nope`, { headers: as(ERIKA) })).status, 404)
  // DELETE is scoped the same way.
  assert.equal((await fetch(`${base}/api/scheduled/${id}`, { method: 'DELETE', headers: as(MAX) })).status, 404)
  assert.equal(state.scheduledMessages.length, 1)
  assert.equal((await fetch(`${base}/api/scheduled/${id}`, { method: 'DELETE', headers: as(ERIKA) })).status, 200)
  assert.equal(state.scheduledMessages.length, 0)
})

test('a sent scheduled mail keeps no body, attachments or Bcc in scheduled.json; a failed one keeps everything', async () => {
  const due = new Date(Date.now() - 1000).toISOString()
  state.scheduledMessages = [
    { id: 'ok', status: 'pending', scheduled: due, accountId: ERIKA, to: 'a@example.test', bcc: 'b@example.test', subject: 'S', text: 'body', html: '<p>body</p>', attachments: [attachment] },
    { id: 'bad', status: 'pending', scheduled: due, accountId: ERIKA, to: 'a@example.test', subject: 'F', text: 'keep me', attachments: [attachment] }
  ]
  processScheduledMessages(async (m) => { if (m.id === 'bad') throw new Error('550 refused'); return { messageId: '<x@example.test>' } })
  await tick()
  const saved = JSON.parse(fs.readFileSync(SCHEDULED_FILE, 'utf-8'))
  const ok = saved.find((m) => m.id === 'ok')
  assert.equal(ok.status, 'sent')
  assert.ok(Date.parse(ok.sentAt) > 0)
  for (const heavy of ['text', 'html', 'attachments', 'bcc']) assert.equal(heavy in ok, false, heavy)
  assert.equal(ok.subject, 'S')
  const bad = saved.find((m) => m.id === 'bad')
  assert.equal(bad.status, 'failed')
  assert.equal(bad.text, 'keep me')
  assert.equal(bad.attachments.length, 1)
})

test('pruneScheduled drops sent entries older than 30 days, never pending or failed ones', () => {
  const now = Date.parse('2026-12-02T12:00:00Z')
  const old = new Date(now - SENT_KEEP_MS - 1000).toISOString()
  const recent = new Date(now - 1000).toISOString()
  state.scheduledMessages = [
    { id: 'old-sent', status: 'sent', sentAt: old },
    { id: 'old-sent-no-stamp', status: 'sent', scheduled: old },
    { id: 'new-sent', status: 'sent', sentAt: recent },
    { id: 'old-failed', status: 'failed', scheduled: old },
    { id: 'old-pending', status: 'pending', scheduled: old }
  ]
  assert.equal(pruneScheduled(now), 2)
  assert.deepEqual(state.scheduledMessages.map((m) => m.id), ['new-sent', 'old-failed', 'old-pending'])
  assert.equal(pruneScheduled(now), 0)
})

test('immediate send: a recipient the server refuses is reported, the others get the mail', async () => {
  const r = await fetch(`${base}/api/send`, { method: 'POST', headers: as(ERIKA), body: JSON.stringify({ to: ['anna@example.test', 'nobody@example.test'], subject: 'x', body: 'y' }) })
  const body = await r.json()
  assert.equal(r.status, 200)
  assert.equal(body.success, true)
  assert.deepEqual(body.rejected, ['nobody@example.test'])
  assert.deepEqual(received, [['anna@example.test']])
  const all = await fetch(`${base}/api/send`, { method: 'POST', headers: as(ERIKA), body: JSON.stringify({ to: ['anna@example.test'], subject: 'x', body: 'y' }) })
  assert.equal('rejected' in await all.json(), false, 'nothing refused: no rejected list')
})

test('scheduled send: the refused recipients are kept on the sent entry', async () => {
  const msg = { id: 'r', status: 'pending', scheduled: new Date(Date.now() - 1000).toISOString(), accountId: ERIKA, from: { address: ERIKA }, to: 'anna@example.test, nobody@example.test', subject: 'S', text: 'T' }
  state.scheduledMessages = [msg]
  processScheduledMessages(sendScheduledMessage)
  for (let i = 0; i < 50 && msg.status === 'pending'; i++) await tick()
  assert.equal(msg.status, 'sent')
  assert.deepEqual(msg.rejected, ['nobody@example.test'])
  assert.deepEqual(received, [['anna@example.test']])
})
