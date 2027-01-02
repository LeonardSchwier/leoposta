import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import http from 'node:http'
import { SMTPServer } from 'smtp-server'

const TOKEN = 'send-once-token-0123456789abcdef'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-sendonce-'))
process.env.LEOPOSTA_TOKEN = TOKEN
process.env.LEOPOSTA_DATA_DIR = DATA_DIR
delete process.env.LEOPOSTA_IMAP_PASS
delete process.env.LEOPOSTA_SMTP_PASS

const { createApp } = await import('./index.js')
const { state } = await import('./lib/state.js')
const { deliveries, deliveryDeps, sendOnce, SENDS_FILE } = await import('./lib/deliveries.js')
const { undoTimers, processScheduledMessages, recoverDeliveries } = await import('./routes/send.js')
const { pause } = await import('./lib/timers.js')
const { getPoolFor } = await import('./lib/imap.js')
const { sendDeps } = await import('./lib/offline/sendOps.js')

const ERIKA = 'erika@example.test'
const H = { 'x-leoposta-token': TOKEN, 'content-type': 'application/json', 'x-account': ERIKA }
let server, base, smtp
let received = []
let onMail = (session, accept) => accept()
let inSent = new Set()
let saveSent = async () => true

before(async () => {
  smtp = new SMTPServer({
    authOptional: true, disabledCommands: ['STARTTLS'],
    onAuth(_a, _s, cb) { cb(null, { user: 'x' }) },
    onData(stream, session, cb) {
      let raw = ''
      stream.on('data', (c) => { raw += c })
      stream.on('end', () => {
        received.push({ raw, id: /^Message-ID: (<.+>)/m.exec(raw)?.[1] })
        onMail(session, cb)
      })
    }
  })
  smtp.on('error', () => {})
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r))
  await new Promise((r) => { server = createApp().listen(0, '127.0.0.1', r) })
  base = `http://127.0.0.1:${server.address().port}`
  state.accounts = [{ id: 'acct-erika', name: 'Erika', email: ERIKA, imapHost: '127.0.0.1', imapPort: 1, imapTls: false, smtpHost: '127.0.0.1', smtpPort: smtp.server.address().port, smtpTls: false, smtpPass: 'x' }]
  deliveryDeps.sentHolds = async (_acct, id) => inSent.has(id)
  deliveryDeps.saveSent = (...args) => saveSent(...args)
  undoTimers.set = () => ({})
  undoTimers.clear = () => {}
})
after(async () => {
  await new Promise((r) => server.close(r))
  await new Promise((r) => smtp.close(r))
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
})
beforeEach(() => {
  received = []
  inSent = new Set()
  onMail = (_session, accept) => accept()
  saveSent = async () => true
  state.scheduledMessages = []
})

const until = async (check) => {
  for (let i = 0; i < 200 && !check(); i += 1) await pause(10)
  assert.ok(check())
}
const send = async (extra) => {
  const res = await fetch(`${base}/api/send`, { method: 'POST', headers: H, body: JSON.stringify({ to: ['anna@example.test'], subject: 'Once', body: 'Text', ...extra }) })
  return { status: res.status, body: await res.json() }
}
const drop = () => { for (const c of smtp.connections) c._socket.destroy() }
const book = () => JSON.parse(fs.readFileSync(SENDS_FILE, 'utf8'))

test('the same send request twice delivers once and answers the same, also at the same moment', async () => {
  const first = await send({ sendId: 'request-one' })
  assert.equal(first.status, 200)
  assert.deepEqual(await send({ sendId: 'request-one' }), first)
  assert.equal(received.length, 1)
  const [a, b] = await Promise.all([send({ sendId: 'request-two' }), send({ sendId: 'request-two' })])
  assert.deepEqual(a, b)
  assert.equal(received.length, 2)
})

test('another text under a delivered request is refused until the user confirms it', async () => {
  await send({ sendId: 'request-edit' })
  const edited = await send({ sendId: 'request-edit', body: 'Other text' })
  assert.deepEqual([edited.status, edited.body.code], [409, 'already_sent'])
  assert.equal(received.length, 1)
  assert.equal((await send({ sendId: 'request-edit', body: 'Other text', resend: true })).status, 200)
  assert.equal(received.length, 2)
  assert.notEqual(received[0].id, received[1].id)
})

test('a connection lost after the mail text: unknown, not repeated, repeated only on request with the same Message-ID', async () => {
  onMail = drop
  const lost = await send({ sendId: 'request-lost' })
  assert.deepEqual([lost.status, lost.body.code], [409, 'send_unknown'])
  assert.equal(received.length, 1)
  onMail = (_session, accept) => accept()
  const again = await send({ sendId: 'request-lost' })
  assert.deepEqual([again.status, again.body.code], [409, 'send_unknown'])
  assert.equal(received.length, 1)
  assert.equal((await send({ sendId: 'request-lost', resend: true })).status, 200)
  assert.equal(received.length, 2)
  assert.equal(received[0].id, received[1].id)
})

test('an unknown outcome is settled by the copy in Sent', async () => {
  onMail = drop
  await send({ sendId: 'request-found' })
  inSent.add(received[0].id)
  const found = await send({ sendId: 'request-found' })
  assert.deepEqual([found.status, found.body.success, found.body.messageId], [200, true, received[0].id])
  assert.equal(received.length, 1)
})

test('a refused mail leaves no trace, so the corrected one goes out', async () => {
  onMail = (_session, accept) => accept(Object.assign(new Error('Content refused'), { responseCode: 554 }))
  assert.equal((await send({ sendId: 'request-refused' })).status, 500)
  onMail = (_session, accept) => accept()
  assert.equal((await send({ sendId: 'request-refused', body: 'Better' })).status, 200)
})

test('a request first tried before the record of sends began is not sent without asking', async () => {
  const attemptedAt = '2020-01-01T00:00:00Z'
  const old = await send({ sendId: 'request-ancient', attemptedAt })
  assert.deepEqual([old.status, old.body.code, received.length], [409, 'send_unknown', 0])
  assert.equal((await send({ sendId: 'request-recent', attemptedAt: new Date().toISOString() })).status, 200)
})

test('the start is on disk before SMTP; if it cannot be written, nothing is sent', async () => {
  let onDisk
  onMail = (_session, accept) => { onDisk = book().sends.find((s) => s.id === 'request-disk'); accept() }
  await send({ sendId: 'request-disk' })
  assert.deepEqual([onDisk.state, onDisk.messageId], ['started', received[0].id])
  fs.renameSync(SENDS_FILE, `${SENDS_FILE}.away`)
  fs.mkdirSync(SENDS_FILE)
  try {
    const refused = await send({ sendId: 'request-nodisk' })
    assert.equal(refused.status, 500)
    assert.match(refused.body.error, /was not sent/)
    assert.equal(received.length, 1)
  } finally {
    fs.rmdirSync(SENDS_FILE)
    fs.renameSync(`${SENDS_FILE}.away`, SENDS_FILE)
  }
})

test('a held or scheduled mail is accepted once; a changed version replaces the one that still waits', async () => {
  const scheduled = '2099-01-01T00:00:00.000Z'
  await send({ sendId: 'request-later', scheduled })
  await send({ sendId: 'request-later', scheduled })
  assert.equal(state.scheduledMessages.length, 1)
  const moved = await send({ sendId: 'request-later', scheduled: '2099-02-01T00:00:00.000Z' })
  assert.equal(moved.status, 200)
  assert.deepEqual(state.scheduledMessages.map((m) => m.scheduled), ['2099-02-01T00:00:00.000Z'])
  const held = await send({ sendId: 'request-undo', undoDelay: 30 })
  assert.deepEqual(await send({ sendId: 'request-undo' }), held, 'the retry of an offline browser carries no delay')
  assert.equal(state.scheduledMessages.length, 2)
})

test('a missing Sent copy is a lasting notice about a delivered mail, and goes when it is dismissed', async () => {
  saveSent = async () => false
  assert.equal((await send({ sendId: 'request-nocopy', subject: 'No copy' })).status, 200)
  await until(() => deliveries().length === 1)
  const [notice] = deliveries()
  assert.deepEqual([notice.kind, notice.account, notice.subject, notice.to], ['no-copy', ERIKA, 'No copy', 'anna@example.test'])
  assert.equal(book().notices.length, 1)
  const status = await (await fetch(`${base}/api/offline/status`, { headers: H })).json()
  assert.deepEqual(status.deliveries.map((d) => d.id), [notice.id])
  assert.equal(received.length, 1)
  const { accounts } = state
  state.accounts = []
  assert.deepEqual(deliveries(), [], 'a removed account has no notices')
  state.accounts = accounts
  const url = `${base}/api/deliveries/${notice.id}`
  assert.equal((await fetch(url, { method: 'DELETE', headers: H })).status, 200)
  assert.equal((await fetch(url, { method: 'DELETE', headers: H })).status, 404)
  assert.deepEqual(deliveries(), [])
})

test('a scheduled mail without a Sent copy gives the same notice', async () => {
  saveSent = async () => { throw new Error('IMAP is gone') }
  const { body } = await send({ sendId: 'request-schednocopy', undoDelay: 30 })
  assert.equal((await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })).status, 200)
  await until(() => deliveries().length === 1)
  assert.equal(deliveries()[0].kind, 'no-copy')
  assert.equal(state.scheduledMessages[0].status, 'sent')
  await fetch(`${base}/api/deliveries/${deliveries()[0].id}`, { method: 'DELETE', headers: H })
})

test('an unknown scheduled mail is sent again only with an explicit confirmation', async () => {
  onMail = drop
  const { body } = await send({ sendId: 'request-schedlost', undoDelay: 30 })
  const url = `${base}/api/scheduled/${body.scheduledId}/send-now`
  const post = (data) => fetch(url, { method: 'POST', headers: H, body: JSON.stringify(data) })
  assert.equal((await post({})).status, 502)
  assert.equal(state.scheduledMessages[0].status, 'unknown')
  onMail = (_session, accept) => accept()
  assert.equal((await post({})).status, 409)
  assert.equal(received.length, 1)
  assert.equal((await post({ resend: true })).status, 200)
  assert.deepEqual([received.length, received[0].id === received[1].id], [2, true])
})

test('a refused repeat of an unknown mail leaves it unknown, so no retry sends it unasked', async () => {
  onMail = drop
  const { body } = await send({ sendId: 'request-refusedagain', undoDelay: 30 })
  const url = `${base}/api/scheduled/${body.scheduledId}/send-now`
  const post = (data) => fetch(url, { method: 'POST', headers: H, body: JSON.stringify(data) })
  assert.equal((await post({})).status, 502)
  onMail = (_session, accept) => accept(Object.assign(new Error('Refused'), { responseCode: 554 }))
  assert.equal((await post({ resend: true })).status, 502)
  assert.equal(state.scheduledMessages[0].status, 'unknown')
  assert.equal(state.scheduledMessages[0].nextAttemptAt, undefined)
  onMail = (_session, accept) => accept()
  const again = await send({ sendId: 'request-refusedagain', undoDelay: 30 })
  assert.deepEqual([again.status, again.body.code, received.length], [409, 'send_unknown', 2])
})

test('after a restart an unfinished filing is checked, and becomes a notice when Sent has no copy', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leoposta-refile-'))
  try {
    const filing = (id) => ({ id, account: ERIKA, messageId: `<${id}@example.test>`, to: 'anna@example.test', subject: id, at: '2026-01-01T00:00:00Z' })
    fs.writeFileSync(path.join(dir, 'sends.json'), JSON.stringify({ since: '2026-01-01T00:00:00Z', sends: [], notices: [], filings: ['found', 'missing', 'later'].map(filing) }))
    const script = `
      const { state } = await import('./server/lib/state.js')
      const d = await import('./server/lib/deliveries.js')
      state.accounts = [{ email: '${ERIKA}' }]
      d.deliveryDeps.sentHolds = async (a, id) => { if (id.includes('later')) throw new Error('down'); return id.includes('found') }
      await d.recoverFilings()
      console.log(JSON.stringify(d.deliveries().map((x) => x.id)))`
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, LEOPOSTA_DATA_DIR: dir }, encoding: 'utf8' })
    assert.deepEqual(JSON.parse(out.trim().split('\n').at(-1)), ['missing'])
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sends.json'), 'utf8')).filings.map((f) => f.id), ['later'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('sendId and saveId must look like an identifier', async () => {
  for (const sendId of ['short', 'x'.repeat(65), 'has space!', 5]) assert.equal((await send({ sendId })).status, 400, String(sendId))
  const draft = (extra) => fetch(`${base}/api/drafts`, { method: 'POST', headers: H, body: JSON.stringify({ subject: 's', ...extra }) })
  for (const extra of [{ saveId: '<x>' }, { replaceSaves: 'abc' }, { replaceSaves: ['a b'] }]) assert.equal((await draft(extra)).status, 400)
})

const LATER = '2099-01-01T00:00:00.000Z'
const cancelHeld = (id) => fetch(`${base}/api/scheduled/${id}`, { method: 'DELETE', headers: H })
const refuse = (_session, accept) => accept(Object.assign(new Error('Content refused'), { responseCode: 554 }))
const accept = (_session, done) => done()

test('a held mail the user cancelled is not sent by a retry, changed or not, until the user confirms it', async () => {
  await send({ sendId: 'held-cancelled', scheduled: LATER })
  assert.equal((await cancelHeld(state.scheduledMessages[0].id)).status, 200)
  for (const body of ['Text', 'Changed']) {
    const asked = await send({ sendId: 'held-cancelled', body, scheduled: LATER })
    assert.deepEqual([asked.status, asked.body.code], [409, 'withdrawn'])
    assert.match(asked.body.error, /cancelled/)
  }
  assert.deepEqual([received.length, state.scheduledMessages.length], [0, 0])
  assert.equal((await send({ sendId: 'held-cancelled', resend: true })).status, 200)
  assert.equal(received.length, 1)
})

test('a failed mail the user discarded is not sent by a retry either', async () => {
  const { body } = await send({ sendId: 'failed-discarded', undoDelay: 30 })
  onMail = refuse
  await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })
  onMail = accept
  await cancelHeld(body.scheduledId)
  assert.equal((await send({ sendId: 'failed-discarded' })).body.code, 'withdrawn')
  assert.equal(received.length, 1)
})

test('a held mail that failed counts as not sent and is replaced by the next try; one that went out is done', async () => {
  const { body } = await send({ sendId: 'held-failed', undoDelay: 30 })
  onMail = refuse
  await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })
  assert.equal(state.scheduledMessages[0].status, 'failed')
  onMail = accept
  assert.equal((await send({ sendId: 'held-failed' })).status, 200)
  assert.equal(received.length, 2)
  assert.deepEqual(state.scheduledMessages, [])

  const next = await send({ sendId: 'held-done', undoDelay: 30 })
  await fetch(`${base}/api/scheduled/${next.body.scheduledId}/send-now`, { method: 'POST', headers: H })
  assert.equal((await send({ sendId: 'held-done' })).body.messageId, received[2].id)
  assert.equal((await send({ sendId: 'held-done', body: 'Other' })).body.code, 'already_sent')
  assert.equal(received.length, 3)
})

test('a held mail with an unknown outcome is asked about, also after it was discarded', async () => {
  const { body } = await send({ sendId: 'held-unknown', undoDelay: 30 })
  onMail = drop
  await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })
  onMail = accept
  assert.equal((await send({ sendId: 'held-unknown' })).body.code, 'send_unknown')
  await cancelHeld(body.scheduledId)
  assert.equal((await send({ sendId: 'held-unknown' })).body.code, 'send_unknown')
  assert.equal(received.length, 1)
})

test('when the changed version is refused, the old one is kept for the user and does not go out by itself', async () => {
  await send({ sendId: 'replace-refused', body: 'Old', scheduled: LATER })
  const [old] = state.scheduledMessages
  const due = () => processScheduledMessages(undefined, () => Date.parse(LATER) + 1)
  let during
  onMail = (session, done) => {
    cancelHeld(old.id).then((res) => { during = [old.status, res.status]; due(); refuse(session, done) })
  }
  assert.equal((await send({ sendId: 'replace-refused', body: 'New' })).status, 500)
  assert.deepEqual(during, ['pending', 409], 'it can neither go out nor be cancelled while it is being replaced')
  due()
  await pause(20)
  assert.equal(received.length, 1)
  assert.deepEqual(state.scheduledMessages.map((m) => [m.text, m.status, m.replacedBy]), [['Old', 'failed', undefined]])
  assert.match(state.scheduledMessages[0].lastError, /changed version/)
  assert.deepEqual(deliveries().map((d) => d.kind), ['failed'])
  onMail = accept
  assert.equal((await send({ sendId: 'replace-refused', body: 'New' })).status, 200)
  assert.deepEqual(state.scheduledMessages, [])
})

test('if it is unknown whether the replacement went out, the old version is kept but not sent by itself', async () => {
  await send({ sendId: 'replace-unknown', body: 'Old', scheduled: LATER })
  onMail = drop
  assert.equal((await send({ sendId: 'replace-unknown', body: 'New' })).body.code, 'send_unknown')
  assert.deepEqual(state.scheduledMessages.map((m) => [m.text, m.status]), [['Old', 'unknown']])
  assert.match(state.scheduledMessages[0].lastError, /may already have been sent/)
  onMail = refuse
  assert.equal((await send({ sendId: 'replace-unknown', body: 'New', resend: true })).status, 500)
  assert.deepEqual(state.scheduledMessages.map((m) => [m.text, m.status]), [['Old', 'unknown']])
  onMail = accept
  assert.equal((await send({ sendId: 'replace-unknown', body: 'Newer', resend: true })).status, 200)
  assert.deepEqual(state.scheduledMessages, [])
})

const acct = () => state.accounts[0]
const refusal = () => Object.assign(new Error('Mailbox unavailable'), { responseCode: 550 })
const lostLine = () => Object.assign(new Error('Timeout'), { code: 'ETIMEDOUT', bodyStarted: true })
const attempt = (id, work, extra = {}) => sendOnce({ id, digest: 'one', acct: acct(), from: ERIKA, ...extra }, work)
const queued = async (messageId) => ({ success: true, queued: true, messageId })
async function queuedThen(id, status) {
  const answer = await attempt(id, queued)
  const copy = { id: `copy-${id}`, accountId: ERIKA, subject: id, text: 'Keep me', status, lastError: 'first', messageId: answer.messageId, scheduled: LATER }
  state.scheduledMessages = [copy]
  return { answer, copy }
}
const never = () => assert.fail('it must not be sent')

test('a mail that waits in the backend outbox: the same request gets the same answer, another text is asked about', async () => {
  const answer = await attempt('queue-waits', queued)
  assert.deepEqual(await attempt('queue-waits', never), answer)
  await assert.rejects(attempt('queue-waits', never, { digest: 'two' }), { code: 'already_sent' })
  assert.equal(book().sends.find((s) => s.id === 'queue-waits').state, 'queued')
})

test('a queued mail that failed is never dropped or answered as sent while its retries fail', async () => {
  const { copy } = await queuedThen('queue-failed', 'failed')
  for (let n = 0; n < 3; n += 1) {
    await assert.rejects(attempt('queue-failed', async () => { throw refusal() }), /Mailbox unavailable/)
    assert.deepEqual(state.scheduledMessages, [copy])
    assert.deepEqual([copy.status, copy.text, copy.replacedBy], ['failed', 'Keep me', undefined])
  }
  await attempt('queue-failed', queued)
  assert.deepEqual(state.scheduledMessages, [], 'queued again, so the failed copy is replaced')
  state.scheduledMessages = [{ ...copy, replacedBy: undefined }]
  await attempt('queue-failed', async (messageId) => ({ success: true, messageId }))
  assert.deepEqual(state.scheduledMessages, [])
  assert.equal((await attempt('queue-failed', never)).success, true)
})

test('a repeat that the backend outbox fails before its request was answered leaves one copy', async () => {
  await queuedThen('queue-quick', 'failed')
  await attempt('queue-quick', (messageId) => {
    sendDeps.keepForReview(acct(), { messageId, subject: 'queue-quick', text: 'Keep me' }, { status: 'failed', lastError: 'second' })
    return queued(messageId)
  })
  assert.deepEqual(state.scheduledMessages.map((x) => [x.text, x.status, x.lastError, x.replacedBy]), [['Keep me', 'failed', 'second', undefined]])
})

test('the backend outbox does not report a mail as failed that was sent meanwhile', async () => {
  const { messageId } = await attempt('queue-sent', async (id) => ({ success: true, messageId: id }))
  sendDeps.keepForReview(acct(), { messageId, subject: 'queue-sent' }, { status: 'failed', lastError: 'late' })
  assert.deepEqual(state.scheduledMessages, [])
})

test('a queued mail that failed is kept when the record of sends cannot be written', async () => {
  const { copy } = await queuedThen('queue-disk', 'failed')
  fs.renameSync(SENDS_FILE, `${SENDS_FILE}.away`)
  fs.mkdirSync(SENDS_FILE)
  try {
    await assert.rejects(attempt('queue-disk', never), /was not sent/)
  } finally {
    fs.rmdirSync(SENDS_FILE)
    fs.renameSync(`${SENDS_FILE}.away`, SENDS_FILE)
  }
  assert.deepEqual([state.scheduledMessages, copy.status], [[copy], 'failed'])
  await assert.rejects(attempt('queue-disk', async () => { throw refusal() }), /Mailbox/)
})

test('an unknown copy whose confirmed repeat is refused stays unknown; an unclear repeat of a failed one becomes unknown', async () => {
  const { copy } = await queuedThen('queue-unknown', 'unknown')
  await assert.rejects(attempt('queue-unknown', never), { code: 'send_unknown' })
  await assert.rejects(attempt('queue-unknown', async () => { throw refusal() }, { resend: true }), /Mailbox/)
  assert.deepEqual([state.scheduledMessages, copy.status], [[copy], 'unknown'])
  await assert.rejects(attempt('queue-unknown', never), { code: 'send_unknown' })

  const second = await queuedThen('queue-unclear', 'failed')
  await assert.rejects(attempt('queue-unclear', async () => { throw lostLine() }), { code: 'send_unknown' })
  assert.deepEqual([state.scheduledMessages, second.copy.status], [[second.copy], 'unknown'])
  await assert.rejects(attempt('queue-unclear', never), { code: 'send_unknown' })
})

test('a queued mail that failed and was discarded is asked about, not answered as sent', async () => {
  const { copy } = await queuedThen('queue-discarded', 'failed')
  assert.equal((await cancelHeld(copy.id)).status, 200)
  await assert.rejects(attempt('queue-discarded', never), { code: 'withdrawn' })
})

test('a crash during a replacement: each version is dropped only when the new one was accepted, and otherwise waits for the user', async () => {
  await send({ sendId: 'crash-held', scheduled: LATER })
  await send({ sendId: 'crash-done' })
  await attempt('crash-queued', queued)
  await assert.rejects(attempt('crash-unknown', async () => { throw lostLine() }))
  await send({ sendId: 'crash-unsaved', scheduled: LATER })
  state.scheduledMessages.splice(1, 1)
  const attemptOf = (id) => book().sends.find((s) => s.id === id).attempt
  const old = (id, status, replacedBy) => ({ id: `${id}-${status}`, status, tracked: true, scheduled: LATER, accountId: ERIKA, messageId: `<${id}-${status}@example.test>`, replacedBy })
  const ids = ['crash-held', 'crash-done', 'crash-queued', 'crash-unknown', 'crash-unsaved', 'crash-never']
  for (const id of ids) for (const status of ['pending', 'failed', 'unknown', 'sent']) state.scheduledMessages.push(old(id, status, id === 'crash-never' ? 'no-such-attempt' : attemptOf(id)))
  const [live] = state.scheduledMessages
  for (let round = 0; round < 2; round += 1) {
    await recoverDeliveries()
    assert.equal(state.scheduledMessages[0], live)
    assert.deepEqual(Object.fromEntries(state.scheduledMessages.slice(1).map((m) => [m.id, m.status])), {
      'crash-held-sent': 'sent', 'crash-done-sent': 'sent', 'crash-queued-sent': 'sent',
      'crash-unknown-pending': 'unknown', 'crash-unknown-failed': 'unknown', 'crash-unknown-unknown': 'unknown', 'crash-unknown-sent': 'sent',
      'crash-unsaved-pending': 'failed', 'crash-unsaved-failed': 'failed', 'crash-unsaved-unknown': 'unknown', 'crash-unsaved-sent': 'sent',
      'crash-never-pending': 'failed', 'crash-never-failed': 'failed', 'crash-never-unknown': 'unknown', 'crash-never-sent': 'sent'
    })
    assert.ok(state.scheduledMessages.every((m) => m.status !== 'sent' || !m.replacedBy))
  }
})

test('a mail confirmed by its copy in Sent stays sent, whatever happens to a version that was to replace it', async () => {
  const { body } = await send({ sendId: 'confirmed-late', undoDelay: 30 })
  onMail = drop
  await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })
  const [msg] = state.scheduledMessages
  await assert.rejects(attempt('confirmed-late', async () => { throw lostLine() }, { digest: 'two', resend: true }), { code: 'send_unknown' })
  assert.ok(msg.replacedBy)
  msg.recheck = true
  inSent.add(msg.messageId)
  await recoverDeliveries()
  await recoverDeliveries()
  assert.deepEqual([msg.status, msg.replacedBy, state.scheduledMessages.length], ['sent', undefined, 1])
})

test('a held mail confirmed by its copy in Sent is recorded as sent, also after its entry is gone', async () => {
  const { body } = await send({ sendId: 'confirmed-held', undoDelay: 30 })
  onMail = drop
  await fetch(`${base}/api/scheduled/${body.scheduledId}/send-now`, { method: 'POST', headers: H })
  onMail = accept
  const [msg] = state.scheduledMessages
  msg.recheck = true
  inSent.add(msg.messageId)
  await recoverDeliveries()
  state.scheduledMessages = []
  assert.equal((await send({ sendId: 'confirmed-held' })).body.success, true)
  assert.equal((await send({ sendId: 'confirmed-held', body: 'Other' })).body.code, 'already_sent')
  assert.equal(received.length, 1)
})

test('Cancel names the status the user saw, so a mail that became unknown is not deleted as waiting', async () => {
  const { body } = await send({ sendId: 'cancel-stale', undoDelay: 30 })
  state.scheduledMessages[0].status = 'unknown'
  const url = `${base}/api/scheduled/${body.scheduledId}?status=`
  const refused = await fetch(`${url}pending`, { method: 'DELETE', headers: H })
  assert.deepEqual([refused.status, (await refused.json()).code], [409, 'status_changed'])
  assert.equal(state.scheduledMessages.length, 1)
  assert.equal((await fetch(`${url}unknown`, { method: 'DELETE', headers: H })).status, 200)
})

test('the reply to an invitation is sent once per request, asks when the outcome is unknown, and reports a missing Sent copy', async () => {
  const ics = ['BEGIN:VCALENDAR', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:plan@example.test', 'DTSTART:20261215T090000Z', 'SUMMARY:Planning',
    'ORGANIZER:mailto:max@example.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${ERIKA}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  const source = Buffer.from(['From: max@example.test', 'Subject: Invite', 'Message-ID: <invite@example.test>', 'MIME-Version: 1.0', 'Content-Type: text/calendar; method=REQUEST', '', ics].join('\r\n'))
  const pool = getPoolFor(state.accounts[0])
  pool.connectP = null
  pool.client = { usable: true, authenticated: 'x', getMailboxLock: async () => ({ release() {} }), fetchOne: async (uid) => ({ uid, source }), logout: async () => {} }
  const reply = async (extra) => {
    const res = await fetch(`${base}/api/message/7/invitation/reply?folder=INBOX`, { method: 'POST', headers: H, body: JSON.stringify({ partstat: 'ACCEPTED', ...extra }) })
    return { status: res.status, body: await res.json() }
  }
  assert.equal((await reply({ sendId: 'x' })).status, 400)
  assert.equal((await reply({ sendId: 'invite-one' })).status, 200)
  assert.equal((await reply({ sendId: 'invite-one' })).status, 200)
  assert.equal(received.length, 1)
  onMail = drop
  const lost = await reply({ sendId: 'invite-two' })
  assert.deepEqual([lost.status, lost.body.code], [409, 'send_unknown'])
  onMail = accept
  assert.equal((await reply({ sendId: 'invite-two' })).body.code, 'send_unknown')
  assert.equal(received.length, 2)
  saveSent = async () => false
  assert.equal((await reply({ sendId: 'invite-two', resend: true })).status, 200)
  assert.deepEqual([received.length, received[1].id === received[2].id], [3, true])
  await until(() => deliveries().length === 1)
  assert.deepEqual([deliveries()[0].kind, deliveries()[0].subject], ['no-copy', 'Accepted: Planning'])
  await fetch(`${base}/api/deliveries/${deliveries()[0].id}`, { method: 'DELETE', headers: H })
  pool.client = null
})

test('invitation edits reject weak or changed previews before sending and keep a successful reply after a later 412', async (t) => {
  const ics = ['BEGIN:VCALENDAR', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:plan@example.test', 'DTSTART:20261215T090000Z', 'SUMMARY:Planning',
    'ORGANIZER:mailto:max@example.test', `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${ERIKA}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  const source = Buffer.from(['From: max@example.test', 'Subject: Invite', 'Message-ID: <invite@example.test>', 'MIME-Version: 1.0', 'Content-Type: text/calendar; method=REQUEST', '', ics].join('\r\n'))
  let cancel = false
  const pool = getPoolFor(state.accounts[0])
  pool.connectP = null
  pool.client = { usable: true, authenticated: 'x', getMailboxLock: async () => ({ release() {} }), fetchOne: async (uid) => ({ uid, source: cancel ? Buffer.from(source.toString().replaceAll('REQUEST', 'CANCEL')) : source }), logout: async () => {} }
  let revision = '"r1"'
  let location = 'Room A'
  let href = '/dav/work/first.ics'
  let acceptedYet = false
  let failReport = false
  const writes = []
  const dav = http.createServer((req, res) => {
    req.resume()
    if (req.method === 'REPORT') {
      const current = ics.replace('METHOD:REQUEST\r\n', '').replace('SUMMARY:Planning', 'SUMMARY:Planning\r\nLOCATION:' + location)
      if (failReport) {
        res.statusCode = 503
        res.end()
        return
      }
      res.statusCode = 207
      res.end('<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>' + href + '</d:href><d:propstat><d:prop>' +
        (revision ? '<d:getetag>' + revision + '</d:getetag>' : '') + '<c:calendar-data>' + current + '</c:calendar-data></d:prop></d:propstat></d:response></d:multistatus>')
      return
    }
    if (req.method === 'PUT' || req.method === 'DELETE') {
      writes.push([req.method, req.url, req.headers['if-match']])
      res.statusCode = acceptedYet ? 412 : 204
      res.end()
      return
    }
    res.statusCode = 207
    res.end('<d:multistatus xmlns:d="DAV:"/>')
  })
  await new Promise((resolve) => dav.listen(0, '127.0.0.1', resolve))
  const account = state.accounts[0]
  Object.assign(account, { davUrl: 'http://127.0.0.1:' + dav.address().port + '/dav/', davUser: ERIKA, davPass: 'x' })
  t.after(async () => {
    pool.client = null
    delete account.davUrl
    delete account.davUser
    delete account.davPass
    await new Promise((resolve) => dav.close(resolve))
  })
  const route = base + '/api/message/7/invitation'
  const query = '?folder=INBOX&calendar=/dav/work/'
  const snapshot = async () => {
    const response = await fetch(route + query, { headers: H })
    assert.equal(response.status, 200)
    const view = await response.json()
    if (revision !== '"r1"' && revision !== '"r2"') {
      assert.equal(view.unverified, true)
      assert.equal(view.stored, null)
    }
    return view.stored
  }
  const write = async (action, preview, confirm = true) => {
    cancel = action === 'remove'
    const response = await fetch(route + '/' + action + query + (confirm ? '&confirm=1' : ''), {
      method: 'POST', headers: H, body: JSON.stringify({ preview, partstat: 'ACCEPTED', sendId: 'invitation-revision' }),
    })
    return { status: response.status, body: await response.json() }
  }
  const reject = async (action, preview, confirm = true) => {
    const result = await write(action, preview, confirm)
    assert.deepEqual([result.status, result.body.code], [409, 'calendar_conflict'])
    assert.equal(received.length, 0)
    assert.deepEqual(writes, [])
  }
  for (const bad of ['W/"r1"', '', 'r1', '"one","two"']) {
    revision = bad
    const displayed = await snapshot()
    for (const action of ['add', 'remove', 'reply']) await reject(action, displayed?.preview)
  }
  revision = '"r1"'
  const displayed = await snapshot()
  assert.match(displayed.preview, /^[0-9a-f]{64}$/)
  assert.equal(displayed.etag, 'r1')
  for (const action of ['add', 'remove', 'reply']) await reject(action, undefined)
  revision = '"r2"'
  for (const action of ['add', 'remove', 'reply']) await reject(action, displayed.preview)
  await reject('reply', displayed.preview, false)
  revision = '"r1"'
  location = 'Room B'
  await reject('reply', displayed.preview)
  location = 'Room A'
  href = '/dav/work/second.ics'
  await reject('reply', displayed.preview)
  href = '/dav/work/first.ics'
  cancel = true
  const cancellation = await snapshot()
  assert.equal((await write('remove', cancellation.preview)).status, 200)
  assert.deepEqual(writes.splice(0), [['DELETE', href, '"r1"']])
  cancel = false
  failReport = true
  const unavailable = await write('reply', displayed.preview)
  assert.notEqual(unavailable.status, 200)
  assert.equal(received.length, 0)
  failReport = false
  onMail = (_session, accept) => {
    acceptedYet = true
    accept()
  }
  const partial = await write('reply', displayed.preview)
  assert.deepEqual([partial.status, partial.body.success, partial.body.sent], [200, true, true])
  assert.match(partial.body.calendarError, /calendar|CalDAV/i)
  assert.deepEqual(writes, [['PUT', href, '"r1"']])
  assert.equal(received.length, 1)
  assert.equal((await write('reply', displayed.preview)).body.sent, true)
  assert.equal(received.length, 1)
})
