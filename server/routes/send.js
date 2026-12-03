import express, { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { state, saveScheduled, resolveAccount, getActiveAccount } from '../lib/state.js'
import { createSmtpTransporter, saveToSentFolder, getPoolFor } from '../lib/imap.js'
import { buildDraftSource, ensureDraftsPath, appendDraft, discardDraft } from '../lib/drafts.js'
import { MailActionError, parseUid } from '../lib/removal.js'
import { scrubOutboundHtml } from '../lib/sanitize.js'
import { pgpOptions, buildPgpMail, PgpSendError } from '../lib/pgpSend.js'
import { afterFailedAttempt, newMessageId } from '../lib/sendRetry.js'

const router = Router()

/** Attachments as Compose sends them (OutboundAttachment: base64 `content`)
 * in nodemailer's shape. Without `encoding: 'base64'` nodemailer would take
 * the base64 text itself as the file content. */
export function outboundAttachments(list) {
  return list.map(a => ({
    filename: a.filename,
    content: a.content,
    encoding: 'base64',
    contentType: a.contentType || 'application/octet-stream'
  }))
}

const list = (v) => (Array.isArray(v) ? v.join(', ') : v) || undefined

/** The nodemailer message for a /api/send body. The compose editor is plain
 * text: an HTML part is only added when the client sends `bodyHtml` (turning
 * the text itself into HTML collapsed its line breaks and dropped anything
 * that looked like a tag, e.g. "<anna@example.com>"). */
export function buildMessageData(acct, { to, cc, bcc, subject, body, bodyHtml, attachments, inReplyTo, references } = {}) {
  const messageData = {
    from: { name: acct.name || acct.email, address: acct.email },
    to: list(to),
    cc: list(cc),
    bcc: list(bcc),
    subject: subject || '(No Subject)',
    text: body || '',
    accountId: acct.email
  }
  if (bodyHtml) messageData.html = scrubOutboundHtml(bodyHtml)
  if (inReplyTo) messageData.inReplyTo = inReplyTo
  if (references) messageData.references = references
  if (Array.isArray(attachments) && attachments.length > 0) {
    messageData.attachments = outboundAttachments(attachments)
  }
  return messageData
}

// POST /api/send
router.post('/send', express.json({ limit: '35mb' }), async (req, res) => {
  // express.json() leaves req.body undefined unless Content-Type is exactly a
  // JSON type; say so instead of crashing on the destructuring below.
  if (!req.body || typeof req.body !== 'object') {
    return res.status(400).json({ success: false, error: 'Expected a JSON body (Content-Type: application/json)' })
  }
  try {
    const { to, scheduled } = req.body
    const acct = resolveAccount(req)

    if (!acct) {
      return res.status(400).json({ error: 'No account configured' })
    }

    if (!to || to.length === 0) {
      return res.status(400).json({ error: 'At least one recipient is required' })
    }

    const messageData = buildMessageData(acct, req.body)
    const pgp = pgpOptions(req.body.pgp)

    if (pgp && scheduled) {
      // A scheduled mail is sent when nobody is there to unlock the key.
      return res.status(400).json({ error: 'Signed or encrypted mail cannot be scheduled yet. Send it now, or turn off Sign/Encrypt.', code: 'pgp_not_schedulable' })
    }
    if (pgp) return res.json(await sendPgp(acct, messageData, pgp))

    if (scheduled) {
      const at = new Date(scheduled)
      if (Number.isNaN(at.getTime())) return res.status(400).json({ error: 'scheduled is not a valid date' })
      const when = at.toISOString()
      const msg = {
        // Random, not Date.now(): two mails scheduled in the same millisecond
        // (two tabs, a quick double send) must not share an id.
        id: randomUUID(),
        ...messageData,
        scheduled: when,
        status: 'pending'
      }
      state.scheduledMessages.push(msg)
      saveScheduled()
      console.log(`[send] SCHEDULED for ${when} (${when <= new Date().toISOString() ? 'PAST — will fire on next 30s tick' : 'future'})`)
      res.json({ success: true, scheduled: true })
    } else {
      const transporter = createSmtpTransporter(acct)
      const date = new Date()
      const info = await transporter.sendMail({ ...messageData, date })
      const messageId = info.messageId
      const rejected = rejectedOf(info)
      console.log(`[send] IMMEDIATE send to ${messageData.to} (id=${messageId})${rejected.length ? `, refused by the server: ${rejected.join(', ')}` : ''}`)
      // Async fire-and-forget; never blocks the response or fails the send.
      saveToSentFolder(acct, messageData, { messageId, date }).catch(err => {
        console.error('[send] saveToSentFolder failed (immediate):', err && err.message)
      })
      res.json({ success: true, messageId, ...(rejected.length ? { rejected } : {}) })
    }
  } catch (err) {
    if (err instanceof PgpSendError) {
      return res.status(err.status).json({ error: err.message, code: err.code, ...(err.missing ? { missing: err.missing } : {}) })
    }
    console.error('Error sending message:', err)
    res.status(500).json({ error: err.message })
  }
})

/**
 * Send a signed and/or encrypted mail (lib/pgpSend.js) and keep its copy in
 * Sent. Everything is built before anything is sent, so a missing key or a
 * locked key sends nothing. A Bcc copy that fails after the main message
 * went out is reported (`bccFailed`), not turned into a failed send that the
 * user would repeat.
 */
async function sendPgp(acct, messageData, pgp) {
  const date = new Date()
  const built = await buildPgpMail(acct, messageData, pgp, { date })
  const transporter = createSmtpTransporter(acct)
  const [main, ...bccCopies] = built.sends
  const rejected = rejectedOf(await transporter.sendMail({ envelope: main.envelope, raw: main.raw }))
  const bccFailed = []
  for (const copy of bccCopies) {
    try {
      await transporter.sendMail({ envelope: copy.envelope, raw: copy.raw })
    } catch (err) {
      console.error(`[send] encrypted Bcc copy to ${copy.bcc} failed:`, err && err.message)
      bccFailed.push(copy.bcc)
    }
  }
  console.log(`[send] IMMEDIATE ${pgp.encrypt ? 'encrypted' : 'signed'} send to ${messageData.to} (id=${built.messageId})`)
  saveToSentFolder(acct, messageData, { messageId: built.messageId, date, raw: built.sentRaw }).catch(err => {
    console.error('[send] saveToSentFolder failed (pgp):', err && err.message)
  })
  return { success: true, messageId: built.messageId, ...(bccFailed.length ? { bccFailed } : {}), ...(rejected.length ? { rejected } : {}) }
}

/**
 * The recipients the SMTP server refused while it accepted the others.
 * nodemailer resolves such a send as a success and lists them in
 * `info.rejected` (it rejects the whole send only when no recipient is left).
 */
export function rejectedOf(info) {
  const list = info && Array.isArray(info.rejected) ? info.rejected : []
  return list.map((r) => (typeof r === 'string' ? r : r && r.address)).filter(Boolean)
}

// A refusal by the server is returned as a value, not thrown: an error thrown
// inside pool.run makes the pool log the shared IMAP client out.
const asOutcome = (fn) => async (client) => {
  try { return await fn(client) } catch (err) {
    if (err instanceof MailActionError) return { error: err.message }
    throw err
  }
}

/** `replaceUid` / `:uid` of a draft: a positive integer (string or number), or null. */
function draftUid(raw) {
  return parseUid(typeof raw === 'number' ? String(raw) : raw)
}

// POST /api/drafts  { to, cc, bcc, subject, body, attachments, replaceUid? }
// Saves the compose window as a draft: APPENDs it to the account's Drafts
// mailbox (SPECIAL-USE \Drafts, else "Drafts", created if missing) flagged
// \Draft \Seen. Recipients and subject are optional. With `replaceUid` (the
// draft that was reopened) the old draft is removed once the new one is
// stored, so saving again never leaves duplicates; if that removal fails the
// new draft is kept and `replaced: false` says so. See lib/drafts.js.
router.post('/drafts', express.json({ limit: '35mb' }), async (req, res) => {
  try {
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const body = req.body || {}
    const replaceUid = body.replaceUid === undefined || body.replaceUid === null ? null : draftUid(body.replaceUid)
    if (body.replaceUid != null && replaceUid === null) return res.status(400).json({ error: 'invalid replaceUid' })
    const source = await buildDraftSource(acct, body)
    const pool = getPoolFor(acct)

    const found = await pool.run(asOutcome(async (client) => ({ folder: await ensureDraftsPath(client) })))
    if (found.error) return res.status(500).json({ error: found.error })
    // One attempt only: retrying an APPEND whose reply was lost would store the draft twice.
    const saved = await pool.run(asOutcome((client) => appendDraft(client, found.folder, source)), 1)
    if (saved.error) return res.status(500).json({ error: saved.error })
    console.log(`[drafts] saved draft to ${acct.email} :: ${saved.folder} (uid=${saved.uid ?? 'unknown'})`)

    const out = { success: true, folder: saved.folder, uid: saved.uid }
    if (replaceUid !== null && replaceUid !== saved.uid) {
      try {
        const gone = await pool.run(asOutcome((client) => discardDraft(client, saved.folder, replaceUid)))
        out.replaced = !gone.error
        if (gone.error) console.error(`[drafts] could not remove the replaced draft ${replaceUid}: ${gone.error}`)
      } catch (err) {
        out.replaced = false
        console.error(`[drafts] could not remove the replaced draft ${replaceUid}:`, err && err.message)
      }
    }
    res.json(out)
  } catch (err) {
    console.error('Error saving draft:', err)
    res.status(500).json({ error: err.message })
  }
})

// DELETE /api/drafts/:uid
// Removes a draft from the Drafts mailbox for good, e.g. once it has been sent.
// Only a message flagged \Draft is removed; one that is already gone is a success.
router.delete('/drafts/:uid', async (req, res) => {
  try {
    const uid = draftUid(req.params.uid)
    if (uid === null) return res.status(400).json({ error: 'invalid draft id' })
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const pool = getPoolFor(acct)
    const out = await pool.run(asOutcome(async (client) => discardDraft(client, await ensureDraftsPath(client), uid)))
    if (out.error) return res.status(500).json({ error: out.error })
    res.json({ success: true, discarded: out.discarded })
  } catch (err) {
    console.error('Error deleting draft:', err)
    res.status(500).json({ error: err.message })
  }
})

/** Whether a scheduled mail belongs to `acct`. One saved before mails carried
 * their account belongs to the active account, which is where it is sent from. */
function belongsTo(msg, acct) {
  if (!acct) return false
  const owner = msg.accountId || (getActiveAccount() && getActiveAccount().email) || ''
  return String(owner).toLowerCase() === String(acct.email).toLowerCase()
}

/** A scheduled mail in the list: what the user needs to recognise and act on
 * it, not its body or its attachments (those are for GET /scheduled/:id). */
function scheduledSummary(m) {
  return {
    id: m.id,
    accountId: m.accountId ?? null,
    to: m.to ?? null,
    cc: m.cc ?? null,
    bcc: m.bcc ?? null,
    subject: m.subject ?? '',
    scheduled: m.scheduled ?? null,
    status: m.status,
    sentAt: m.sentAt ?? null,
    attempts: m.attempts ?? 0,
    lastError: m.lastError ?? null,
    nextAttemptAt: m.nextAttemptAt ?? null,
    rejected: m.rejected ?? [],
    attachmentCount: Array.isArray(m.attachments) ? m.attachments.length : 0
  }
}

// GET /api/scheduled: the scheduled, sent and failed mail of the account.
router.get('/scheduled', (req, res) => {
  const acct = resolveAccount(req)
  res.json({ messages: state.scheduledMessages.filter((m) => belongsTo(m, acct)).map(scheduledSummary) })
})

// GET /api/scheduled/:id: the whole mail, to edit it in Compose.
router.get('/scheduled/:id', (req, res) => {
  const msg = state.scheduledMessages.find((m) => m.id === req.params.id && belongsTo(m, resolveAccount(req)))
  if (!msg) return res.status(404).json({ error: 'Message not found' })
  res.json(msg)
})

// DELETE /api/scheduled/:id
router.delete('/scheduled/:id', (req, res) => {
  const acct = resolveAccount(req)
  const idx = state.scheduledMessages.findIndex(m => m.id === req.params.id && belongsTo(m, acct))
  if (idx !== -1) {
    state.scheduledMessages.splice(idx, 1)
    saveScheduled()
    res.json({ success: true })
  } else {
    res.status(404).json({ error: 'Message not found' })
  }
})

export async function sendScheduledMessage(msg) {
  const acct = msg.accountId
    ? state.accounts.find(a => a.email.toLowerCase() === msg.accountId.toLowerCase())
    : getActiveAccount()
  if (!acct) throw new Error('No account configured')

  const messageData = {
    from: msg.from,
    to: msg.to,
    cc: msg.cc,
    bcc: msg.bcc,
    subject: msg.subject,
    text: msg.text,
    // One Message-ID for every attempt (see lib/sendRetry.js); undefined lets nodemailer make one.
    messageId: msg.messageId || undefined,
    inReplyTo: msg.inReplyTo,
    references: msg.references,
    html: scrubOutboundHtml(msg.html) || undefined
  }

  if (msg.attachments && msg.attachments.length > 0) {
    messageData.attachments = outboundAttachments(msg.attachments)
  }

  const transporter = createSmtpTransporter(acct)
  const date = new Date()
  const info = await transporter.sendMail({ ...messageData, date })
  const messageId = info.messageId
  // Async fire-and-forget; never blocks the scheduler or fails the send.
  saveToSentFolder(acct, messageData, { messageId, date }).catch(err => {
    console.error('[send] saveToSentFolder failed (scheduled):', err && err.message)
  })
  return { messageId, rejected: rejectedOf(info) }
}

/** How long a sent scheduled mail stays in the list (as a stub, see below). */
export const SENT_KEEP_MS = 30 * 24 * 60 * 60 * 1000

/** Drop sent entries older than SENT_KEEP_MS (by `sentAt`, else their
 * scheduled time). Pending and failed mail is never dropped: the user acts
 * on it. Returns how many were removed; the caller saves. */
export function pruneScheduled(now = Date.now()) {
  const before = state.scheduledMessages.length
  state.scheduledMessages = state.scheduledMessages.filter((m) => {
    if (m.status !== 'sent') return true
    const at = Date.parse(m.sentAt || m.scheduled)
    return !Number.isFinite(at) || now - at <= SENT_KEEP_MS
  })
  return before - state.scheduledMessages.length
}

// What a sent mail no longer needs: it is in Sent on the server, and
// scheduled.json is rewritten on every status change.
const SENT_DROPS = ['text', 'html', 'attachments', 'bcc']

// Messages whose send is in flight. They stay `pending` on disk until the send
// resolves (a crash mid-send re-sends rather than loses the mail), so the
// 30 s tick needs this to know it must not dispatch them again: a slow SMTP
// server or a large attachment would otherwise send the same mail every tick.
const inFlight = new Set()

/** When a pending message is next due: its retry time after a failed attempt, else its scheduled time. */
function dueAtMs(msg) {
  const retry = Date.parse(msg.nextAttemptAt)
  return Number.isFinite(retry) ? retry : Date.parse(msg.scheduled)
}

/**
 * Writes scheduled.json and never throws. The outcome of a send decides a message's status,
 * in memory, first; failing to save it (disk full, no permission) is logged and must not turn
 * a delivered mail into a failed one, nor escape as an unhandled rejection, which ends the
 * server process on Node 22. After a restart a mail that could not be saved is pending on
 * disk again; there is nothing better to do without a durable store.
 */
function persistScheduled() {
  try {
    saveScheduled()
  } catch (err) {
    console.error('[send] could not save scheduled.json (keeping the state in memory):', err && err.message)
  }
}

/**
 * One scheduler tick. `send` and `clock` (milliseconds) are injectable for tests.
 * A transient failure (no network, a 4xx reply) keeps the message pending and retries after
 * a delay; a permanent one marks it failed. See lib/sendRetry.js and
 * docs/design/review-2026-11-20-scheduled-retry.md.
 */
export function processScheduledMessages(send = sendScheduledMessage, clock = Date.now) {
  const tickMs = clock()
  if (pruneScheduled(tickMs) > 0) persistScheduled()
  const dueMessages = state.scheduledMessages.filter(
    m => m.status === 'pending' && !inFlight.has(m) && dueAtMs(m) <= tickMs
  )
  if (dueMessages.length === 0) return

  // The Message-ID is fixed before the first attempt and saved, so every retry, also one
  // after a restart, carries the same one.
  let created = false
  for (const msg of dueMessages) {
    if (!msg.messageId) {
      msg.messageId = newMessageId(msg.from && msg.from.address)
      created = true
    }
  }
  if (created) persistScheduled()

  for (const msg of dueMessages) {
    inFlight.add(msg)
    Promise.resolve().then(() => send(msg)).then((result) => {
      msg.status = 'sent'
      msg.sentAt = new Date(clock()).toISOString()
      delete msg.nextAttemptAt
      for (const key of SENT_DROPS) delete msg[key]
      const rejected = rejectedOf(result)
      if (rejected.length) msg.rejected = rejected
      persistScheduled()
    }, err => {
      const outcome = afterFailedAttempt(msg, err, clock())
      Object.assign(msg, outcome)
      if (outcome.status === 'failed') delete msg.nextAttemptAt
      console.error(
        `Error sending scheduled message ${msg.id}: ${outcome.lastError} ` +
        (outcome.status === 'pending' ? `(attempt ${outcome.attempts}, trying again at ${outcome.nextAttemptAt})` : `(attempt ${outcome.attempts}, giving up)`)
      )
      persistScheduled()
    }).catch(err => {
      console.error('[send] scheduled message bookkeeping failed:', err && err.message)
    }).finally(() => inFlight.delete(msg))
  }
}

export default router
