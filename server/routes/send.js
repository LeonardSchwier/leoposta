import express, { Router } from 'express'
import { randomUUID } from 'node:crypto'
import { state, saveScheduled, resolveAccount, getActiveAccount, isSmtpLocked } from '../lib/state.js'
import { LockedPassword } from '../lib/credentialLocks.js'
import { after, cancel } from '../lib/timers.js'
import { createSmtpTransporter, getPoolFor } from '../lib/imap.js'
import { isUnreachable } from '../lib/offline/read.js'
import { offline } from '../lib/offline/index.js'
import { discardSave, queueDraftSave, queueDraftDiscard, retireDraftSaves } from '../lib/offline/draftOps.js'
import { buildDraftSource, ensureDraftsPath, appendDraft, discardDraft, discardEarlierSaves } from '../lib/drafts.js'
import { MailActionError, parseUid } from '../lib/removal.js'
import { scrubOutboundHtml } from '../lib/sanitize.js'
import { assertMailText, MailInputError } from '../lib/mailBuild.js'
import { pgpOptions, buildPgpMail, PgpSendError } from '../lib/pgpSend.js'
import { buildSmimeMail } from '../lib/smime/send.js'
import { SmimeError } from '../lib/smime/errors.js'
import { queueSend, sendDeps, shouldQueueSend } from '../lib/offline/sendOps.js'
import { accepted, deliveriesChanged, digestOf, dismissDelivery, isBeingReplaced, isRecordedAsSent, noteDiscarded, noteSent, recoverFilings, sendOnce, SendUnsure, settleReplaced, wasSent } from '../lib/deliveries.js'
import { afterFailedAttempt, describeSendError, mayHaveBeenSent, newMessageId, rejectedOf } from '../lib/sendRetry.js'
import { senderOf } from '../lib/sender.js'

const router = Router()

export function outboundAttachments(list) {
  return list.map(a => ({
    filename: a.filename,
    content: a.content,
    encoding: 'base64',
    contentType: a.contentType || 'application/octet-stream'
  }))
}

const list = (v) => (Array.isArray(v) ? v.join(', ') : v) || undefined

export function buildMessageData(acct, { from, to, cc, bcc, subject, body, bodyHtml, attachments, inReplyTo, references } = {}) {
  assertMailText({ body, bodyHtml, attachments })
  const messageData = {
    from: senderOf(acct, from),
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

const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/
export const isRequestId = (v) => typeof v === 'string' && REQUEST_ID.test(v)

async function imapDown(acct) {
  try {
    await getPoolFor(acct).run(async () => true)
    return false
  } catch (err) {
    return isUnreachable(err)
  }
}

router.post('/send', express.json({ limit: '35mb' }), async (req, res) => {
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
    const smime = pgpOptions(req.body.smime)
    if (smime && pgpOptions(req.body.pgp)) {
      return res.status(400).json({ error: 'Choose either OpenPGP or S/MIME, not both', code: 'two_protections' })
    }
    const pgp = smime || pgpOptions(req.body.pgp)

    const hasUndo = Object.hasOwn(req.body, 'undoDelay')
    const undoDelay = req.body.undoDelay
    if (hasUndo && !(Number.isInteger(undoDelay) && undoDelay >= 1 && undoDelay <= 120)) {
      return res.status(400).json({ error: 'undoDelay must be a whole number of seconds from 1 to 120' })
    }
    if (pgp && (scheduled || hasUndo)) {
      return res.status(400).json({ error: 'Signed or encrypted mail cannot be scheduled yet. Send it now, or turn off Sign/Encrypt.', code: 'pgp_not_schedulable' })
    }
    if (pgp && messageData.from.address !== acct.email) {
      return res.status(400).json({ error: 'Signing and encryption work with the account address only. Choose it as the sender, or turn off Sign/Encrypt.', code: 'pgp_alias' })
    }
    const at = scheduled ? new Date(scheduled) : null
    if (at && Number.isNaN(at.getTime())) return res.status(400).json({ error: 'scheduled is not a valid date' })
    if (req.body.sendId !== undefined && !isRequestId(req.body.sendId)) return res.status(400).json({ error: 'sendId must be 8 to 64 letters, digits or hyphens' })

    if (!at && !hasUndo && isSmtpLocked(acct)) return smtpLocked(res)
    const request = {
      id: req.body.sendId, digest: digestOf(acct, req.body), attemptedAt: req.body.attemptedAt,
      resend: req.body.resend === true, hold: !!at || hasUndo, acct, from: messageData.from.address
    }
    res.json(await sendOnce(request, (messageId) => {
      const data = { ...messageData, messageId }
      if (pgp) return sendProtected(acct, data, pgp, smime ? buildSmimeMail : buildPgpMail)
      if (at) return holdUntil(data, at)
      if (hasUndo) return holdForUndo(data, undoDelay)
      return sendDirect(acct, data)
    }))
  } catch (err) {
    if (err instanceof PgpSendError) {
      return res.status(err.status).json({ error: err.message, code: err.code, ...(err.missing ? { missing: err.missing } : {}) })
    }
    if (err instanceof MailInputError || err instanceof SmimeError || err instanceof SendUnsure) return res.status(err.status).json({ error: err.message, code: err.code })
    console.error('Error sending message:', err)
    res.status(500).json({ error: err.message })
  }
})

function holdForUndo(messageData, undoDelay) {
  const msg = {
    id: randomUUID(),
    ...messageData,
    scheduled: new Date(Date.now() + undoDelay * 1000).toISOString(),
    status: 'pending',
    tracked: true,
    undo: true
  }
  saveScheduled([...state.scheduledMessages, msg])
  armUndoTimer(msg)
  console.log(`[send] HELD for ${undoDelay}s (undo send) to ${messageData.to}`)
  return { success: true, scheduledId: msg.id, sendAt: msg.scheduled }
}

function holdUntil(messageData, at) {
  const when = at.toISOString()
  saveScheduled([...state.scheduledMessages, { id: randomUUID(), ...messageData, scheduled: when, status: 'pending', tracked: true }])
  console.log(`[send] SCHEDULED for ${when} (${when <= new Date().toISOString() ? 'PAST — will fire on next 30s tick' : 'future'})`)
  return { success: true, scheduled: true }
}

async function sendDirect(acct, messageData) {
  const date = new Date()
  let info
  try {
    info = await createSmtpTransporter(acct).sendMail({ ...messageData, date })
  } catch (err) {
    if (!shouldQueueSend(err) || !(await imapDown(acct))) throw err
    const queued = await offline.withCopy(acct, (store) => ({ messageId: queueSend(store, { messageData, date }) })).catch(() => null)
    if (!queued) throw err
    console.log(`[send] QUEUED to ${messageData.to}: the mail server cannot be reached`)
    return { success: true, queued: true, messageId: queued.messageId }
  }
  const { messageId } = messageData
  const rejected = rejectedOf(info)
  const answer = { success: true, messageId, ...(rejected.length ? { rejected } : {}) }
  console.log(`[send] IMMEDIATE send to ${messageData.to} (id=${messageId})${rejected.length ? `, refused by the server: ${rejected.join(', ')}` : ''}`)
  void accepted(acct, messageData, { messageId, date, answer })
  return answer
}

async function sendProtected(acct, messageData, pgp, build) {
  const date = new Date()
  const built = await build(acct, messageData, pgp, { date, messageId: messageData.messageId })
  const transporter = createSmtpTransporter(acct)
  const [main, ...bccCopies] = built.sends
  const rejected = rejectedOf(await transporter.sendMail({ envelope: main.envelope, raw: main.raw }))
  const answerWith = (failed) => ({ success: true, messageId: built.messageId, ...(failed.length ? { bccFailed: failed } : {}), ...(rejected.length ? { rejected } : {}) })
  void accepted(acct, messageData, { messageId: built.messageId, date, raw: built.sentRaw, answer: answerWith(bccCopies.map((copy) => copy.bcc)) })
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
  return answerWith(bccFailed)
}

export { rejectedOf }

const asOutcome = (fn) => async (client) => {
  try { return await fn(client) } catch (err) {
    if (err instanceof MailActionError) return { error: err.message }
    throw err
  }
}

function draftUid(raw) {
  return parseUid(typeof raw === 'number' ? String(raw) : raw)
}

router.post('/drafts', express.json({ limit: '35mb' }), async (req, res) => {
  let queue = null
  try {
    const acct = resolveAccount(req)
    if (!acct) return res.status(400).json({ error: 'No account configured' })
    const body = req.body || {}
    const replaceUid = body.replaceUid === undefined || body.replaceUid === null ? null : draftUid(body.replaceUid)
    if (body.replaceUid != null && replaceUid === null) return res.status(400).json({ error: 'invalid replaceUid' })
    const replaceSaves = body.replaceSaves ?? []
    const idsOk = (body.saveId === undefined || isRequestId(body.saveId)) && Array.isArray(replaceSaves) && replaceSaves.length <= 20 && replaceSaves.every(isRequestId)
    if (!idsOk) return res.status(400).json({ error: 'invalid saveId or replaceSaves' })
    const source = await buildDraftSource(acct, body)
    queue = { acct, source, replaceUid, replaceSaves }
    const pool = getPoolFor(acct)

    const found = await pool.run(asOutcome(async (client) => ({ folder: await ensureDraftsPath(client) })))
    if (found.error) return res.status(500).json({ error: found.error })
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
    if (replaceSaves.length) {
      await offline.withCopy(acct, (store) => retireDraftSaves(store, replaceSaves.filter((id) => id !== body.saveId))).catch((err) => {
        console.error('[drafts] could not retire a pending copy:', err.message)
      })
      await pool.run((client) => discardEarlierSaves(client, saved, replaceSaves)).catch((err) => {
        console.error('[drafts] could not remove an earlier copy of the draft:', err?.message)
      })
    }
    res.json(out)
  } catch (err) {
    if (err instanceof MailInputError) return res.status(err.status).json({ error: err.message, code: err.code })
    if (queue && isUnreachable(err)) {
      const queued = await offline.withCopy(queue.acct, (store) => ({ folder: queueDraftSave(store, queue) })).catch(() => null)
      if (queued) return res.json({ success: true, queued: true, folder: queued.folder })
    }
    console.error('Error saving draft:', err)
    res.status(500).json({ error: err.message })
  }
})

router.delete('/drafts/by-save/:saveId', async (req, res) => {
  const { saveId } = req.params
  if (!isRequestId(saveId)) return res.status(400).json({ error: 'invalid saveId' })
  const acct = resolveAccount(req)
  if (!acct) return res.status(400).json({ error: 'No account configured' })
  try {
    const queued = await offline.withCopy(acct, (store) => {
      const matches = op => op.kind === 'draft-save' && op.payload.saveId === saveId
      if (!store.pending().some(matches) && !store.failedOps().some(matches)) return false
      queueDraftDiscard(store, saveId)
      return true
    })
    if (queued) return res.json({ success: true, queued: true })
    const result = await getPoolFor(acct).run(asOutcome((client) => discardSave(client, saveId)))
    if (result.error) return res.status(500).json({ error: result.error })
    res.json({ success: true, discarded: result.discarded })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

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

function belongsTo(msg, acct) {
  if (!acct) return false
  const owner = msg.accountId || (getActiveAccount() && getActiveAccount().email) || ''
  return String(owner).toLowerCase() === String(acct.email).toLowerCase()
}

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

router.get('/scheduled', (req, res) => {
  const acct = resolveAccount(req)
  res.json({ messages: state.scheduledMessages.filter((m) => belongsTo(m, acct)).map(scheduledSummary) })
})

router.get('/scheduled/:id', (req, res) => {
  const msg = state.scheduledMessages.find((m) => m.id === req.params.id && belongsTo(m, resolveAccount(req)))
  if (!msg) return res.status(404).json({ error: 'Message not found' })
  res.json(msg)
})

router.delete('/scheduled/:id', (req, res) => {
  const acct = resolveAccount(req)
  const idx = state.scheduledMessages.findIndex(m => m.id === req.params.id && belongsTo(m, acct))
  if (idx === -1) return res.status(404).json({ error: 'Message not found' })
  const { status } = state.scheduledMessages[idx]
  if (status === 'sent') {
    return res.status(409).json({ error: 'The message was already sent', code: 'already_sent' })
  }
  if (inFlight.has(state.scheduledMessages[idx]) || isBeingReplaced(state.scheduledMessages[idx])) {
    return res.status(409).json({ error: 'The message is already being sent', code: 'already_sending' })
  }
  const shown = req.query?.status
  if (shown !== undefined && shown !== status) {
    return res.status(409).json({ error: 'The message is no longer in the state that was shown. Open Scheduled mail again.', code: 'status_changed' })
  }
  try {
    noteDiscarded(state.scheduledMessages[idx])
    saveScheduled(state.scheduledMessages.filter((_, index) => index !== idx))
  } catch {
    return res.status(500).json({ error: 'Cancellation failed. The message is still scheduled.' })
  }
  disarmUndoTimer(req.params.id)
  deliveriesChanged()
  res.json({ success: true })
})

router.delete('/deliveries/:id', (req, res) => {
  try {
    if (!dismissDelivery(req.params.id)) return res.status(404).json({ error: 'Notice not found' })
    res.json({ success: true })
  } catch (err) {
    res.status(500).json({ error: `The notice could not be removed: ${err?.message}` })
  }
})

function smtpLocked(res) {
  const err = new LockedPassword('SMTP')
  return res.status(423).json({ error: err.message, code: err.code })
}

router.post('/scheduled/:id/send-now', async (req, res) => {
  const msg = state.scheduledMessages.find(m => m.id === req.params.id && belongsTo(m, resolveAccount(req)))
  if (!msg) return res.status(404).json({ error: 'Message not found' })
  const again = msg.status === 'unknown' && req.body?.resend === true
  if ((msg.status !== 'pending' && !again) || inFlight.has(msg) || isBeingReplaced(msg)) {
    return res.status(409).json({ error: 'The message is not waiting to be sent', code: 'not_pending' })
  }
  if (isSmtpLocked(scheduledAccount(msg))) return smtpLocked(res)
  disarmUndoTimer(msg.id)
  const outcome = await sendOne(msg)
  if (outcome.ok) return res.json({ success: true, ...(msg.rejected ? { rejected: msg.rejected } : {}) })
  res.status(502).json({ error: msg.lastError || 'The message could not be sent' })
})

function scheduledAccount(msg) {
  return msg.accountId
    ? state.accounts.find(a => a.email.toLowerCase() === msg.accountId.toLowerCase())
    : getActiveAccount()
}

export async function sendScheduledMessage(msg) {
  const acct = scheduledAccount(msg)
  if (!acct) throw new Error('No account configured')

  const messageData = {
    from: msg.from,
    to: msg.to,
    cc: msg.cc,
    bcc: msg.bcc,
    subject: msg.subject,
    text: msg.text,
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
  void accepted(acct, messageData, { messageId, date })
  return { messageId, rejected: rejectedOf(info) }
}

export const SENT_KEEP_MS = 30 * 24 * 60 * 60 * 1000

export function pruneScheduled(now = Date.now()) {
  const before = state.scheduledMessages.length
  state.scheduledMessages = state.scheduledMessages.filter((m) => {
    if (m.status !== 'sent') return true
    const at = Date.parse(m.sentAt || m.scheduled)
    return !Number.isFinite(at) || now - at <= SENT_KEEP_MS
  })
  return before - state.scheduledMessages.length
}

const SENT_DROPS = ['text', 'html', 'attachments', 'bcc']

const inFlight = new Set()

function dueAtMs(msg) {
  const retry = Date.parse(msg.nextAttemptAt)
  return Number.isFinite(retry) ? retry : Date.parse(msg.scheduled)
}

function persistScheduled() {
  try {
    saveScheduled()
  } catch (err) {
    console.error('[send] could not save scheduled.json (keeping the state in memory):', err && err.message)
  }
}

export const undoTimers = {
  set: (fn, ms) => after(ms, fn),
  clear: (handle) => cancel(handle)
}
const armedUndo = new Map()

function armUndoTimer(msg) {
  const ms = Math.max(0, dueAtMs(msg) - Date.now()) + 50
  armedUndo.set(msg.id, undoTimers.set(() => {
    armedUndo.delete(msg.id)
    processScheduledMessages()
  }, ms))
}

function disarmUndoTimer(id) {
  if (!armedUndo.has(id)) return
  undoTimers.clear(armedUndo.get(id))
  armedUndo.delete(id)
}

function markSent(msg, result, clock) {
  msg.status = 'sent'
  msg.sentAt = new Date(clock()).toISOString()
  for (const key of ['nextAttemptAt', 'sendingAt', 'recheck', 'replacedBy', ...SENT_DROPS]) delete msg[key]
  noteSent(msg.messageId)
  const rejected = rejectedOf(result)
  if (rejected.length) msg.rejected = rejected
}

async function markFailed(msg, err, clock, wasUnknown) {
  const attempt = afterFailedAttempt(msg, err, clock())
  const outcome = wasUnknown ? { ...attempt, status: 'unknown', nextAttemptAt: undefined } : attempt
  if (outcome.status === 'unknown') {
    const found = await wasSent(msg.accountId, msg.messageId).catch(() => null)
    if (found) return markSent(msg, null, clock)
    if (found === null) msg.recheck = true
  }
  Object.assign(msg, outcome)
  delete msg.sendingAt
  if (outcome.status !== 'pending') delete msg.nextAttemptAt
  console.error(
    `Error sending scheduled message ${msg.id}: ${outcome.lastError} ` +
    (outcome.status === 'pending' ? `(attempt ${outcome.attempts}, trying again at ${outcome.nextAttemptAt})` : `(attempt ${outcome.attempts}, giving up)`)
  )
}

function recordStart(msg, clock) {
  const earlier = { status: msg.status, recheck: msg.recheck }
  if (!msg.messageId) msg.messageId = newMessageId(msg.from && msg.from.address)
  Object.assign(msg, { status: 'pending', tracked: true, sendingAt: new Date(clock()).toISOString() })
  delete msg.recheck
  delete msg.replacedBy
  try {
    saveScheduled()
    return true
  } catch (err) {
    msg.status = earlier.status
    if (earlier.recheck) msg.recheck = true
    delete msg.sendingAt
    msg.lastError = `Not started: Leoposta could not write to its data directory (${describeSendError(err)})`
    if (msg.status === 'pending') msg.nextAttemptAt = new Date(clock() + 60_000).toISOString()
    console.error(`[send] scheduled message ${msg.id} not started, scheduled.json could not be saved:`, err && err.message)
    return false
  }
}

async function sendOne(msg, send = sendScheduledMessage, clock = Date.now) {
  inFlight.add(msg)
  const wasUnknown = msg.status === 'unknown'
  try {
    if (!recordStart(msg, clock)) return { ok: false }
    try {
      markSent(msg, await send(msg), clock)
    } catch (err) {
      await markFailed(msg, err, clock, wasUnknown)
    }
    persistScheduled()
    return { ok: msg.status === 'sent' }
  } catch (err) {
    console.error('[send] scheduled message bookkeeping failed:', err && err.message)
    return { ok: false }
  } finally {
    inFlight.delete(msg)
    deliveriesChanged()
  }
}

function mayBeInterrupted(m, nowMs) {
  if (m.sendingAt) return true
  if (m.tracked) return false
  return m.attempts > 0 ? mayHaveBeenSent(m.lastError) || dueAtMs(m) <= nowMs : !!m.messageId
}

function findInterrupted(clock) {
  const waiting = state.scheduledMessages.filter((m) => m.status === 'pending' && !inFlight.has(m) && (m.sendingAt || !m.tracked))
  for (const msg of waiting) {
    if (!mayBeInterrupted(msg, clock())) {
      msg.tracked = true
      continue
    }
    Object.assign(msg, { status: 'unknown', recheck: true, lastError: 'Leoposta stopped or lost the connection while sending (not sent again: the server may already have received this mail)' })
    delete msg.sendingAt
    delete msg.nextAttemptAt
  }
  if (waiting.length) {
    persistScheduled()
    deliveriesChanged()
  }
}

async function recheckUnknown(clock) {
  for (const msg of state.scheduledMessages.filter((m) => m.status === 'unknown' && m.recheck)) {
    const found = await wasSent(msg.accountId, msg.messageId).catch(() => null)
    if (found === null || msg.status !== 'unknown' || inFlight.has(msg)) continue
    if (found) markSent(msg, null, clock)
    else delete msg.recheck
    persistScheduled()
    deliveriesChanged()
  }
}

let recovering = null
export function recoverDeliveries(clock = Date.now) {
  findInterrupted(clock)
  settleReplaced()
  recovering ??= Promise.all([recheckUnknown(clock), recoverFilings()])
    .catch((err) => { console.error('[send] could not check earlier sends:', err?.message) })
    .finally(() => { recovering = null })
  return recovering
}

sendDeps.keepForReview = (acct, message, { status, lastError, recheck }) => {
  if (!isRecordedAsSent(message.messageId) && !state.scheduledMessages.some((m) => m.messageId === message.messageId && !m.replacedBy)) {
    const at = new Date().toISOString()
    state.scheduledMessages = [...state.scheduledMessages, { id: randomUUID(), ...message, accountId: acct.email, scheduled: at, firstAttemptAt: at, attempts: 1, status, lastError, ...(recheck ? { recheck } : {}) }]
    deliveriesChanged()
  }
  saveScheduled()
}

export function processScheduledMessages(send = sendScheduledMessage, clock = Date.now) {
  const tickMs = clock()
  void recoverDeliveries(clock)
  if (pruneScheduled(tickMs) > 0) persistScheduled()
  const dueMessages = state.scheduledMessages.filter(
    m => m.status === 'pending' && !m.replacedBy && !inFlight.has(m) && dueAtMs(m) <= tickMs
  )
  for (const msg of dueMessages) {
    if (isSmtpLocked(scheduledAccount(msg))) continue
    disarmUndoTimer(msg.id)
    void sendOne(msg, send, clock)
  }
}

export default router
