import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { DATA_DIR, noteAside, saveScheduled, state } from './state.js'
import { readJsonFile, writeFileAtomic } from './jsonFile.js'
import { saveToSentFolder } from './imap.js'
import { sentHolds } from './sentCopy.js'
import { describeSendError, isAmbiguousFailure, newMessageId } from './sendRetry.js'

export const SENDS_FILE = path.join(DATA_DIR, 'sends.json')
export const SENDS_KEEP_MS = 30 * 24 * 60 * 60 * 1000

export const deliveryDeps = { sentHolds, saveSent: saveToSentFolder }

const isBook = (v) => !!v && typeof v === 'object' && Number.isFinite(Date.parse(v.since)) &&
  ['sends', 'filings', 'notices'].every((key) => Array.isArray(v[key]) && v[key].every((x) => x && typeof x === 'object'))

let book = readJsonFile(SENDS_FILE, { fallback: null, isValid: isBook, label: 'sends.json', onAside: noteAside })
if (!book) {
  book = { since: new Date().toISOString(), sends: [], filings: [], notices: [] }
  trySave()
}

function save() {
  writeFileAtomic(SENDS_FILE, JSON.stringify(book), { mode: 0o600 })
}

function trySave() {
  try {
    save()
  } catch (err) {
    console.error('[send] could not save sends.json (keeping the state in memory):', err?.message)
  }
}

const listeners = new Set()
export function onDeliveries(listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function deliveriesChanged() {
  for (const listener of listeners) listener()
}

const textOf = (value) => (Array.isArray(value) ? value.join(', ') : typeof value === 'string' ? value : '')
const NEEDS_DECISION = new Set(['unknown', 'failed'])

export function deliveries() {
  const waiting = state.scheduledMessages.filter((m) => NEEDS_DECISION.has(m.status)).map((m) => ({
    id: m.id, kind: m.status, account: m.accountId ?? '', to: textOf(m.to), subject: m.subject ?? '', at: m.sendingAt ?? m.firstAttemptAt ?? m.scheduled ?? ''
  }))
  return [...waiting, ...book.notices].filter((d) => !d.account || accountOf(d.account))
}

export function dismissDelivery(id) {
  const rest = book.notices.filter((n) => n.id !== id)
  if (rest.length === book.notices.length) return false
  book.notices = rest
  save()
  deliveriesChanged()
  return true
}

export function accountOf(email) {
  return state.accounts.find((a) => String(a.email).toLowerCase() === String(email).toLowerCase())
}

export async function wasSent(email, messageId) {
  if (!messageId) return false
  const acct = accountOf(email)
  if (!acct) throw new Error('No account configured')
  return deliveryDeps.sentHolds(acct, messageId)
}

const activeFilings = new Set()

function finishFiling(filing, saved) {
  activeFilings.delete(filing.id)
  book.filings = book.filings.filter((f) => f.id !== filing.id)
  if (!saved) book.notices = [...book.notices, { ...filing, kind: 'no-copy' }]
  trySave()
  if (!saved) deliveriesChanged()
}

export function accepted(acct, messageData, { messageId, date, raw, answer }) {
  const filing = {
    id: randomUUID(), account: acct.email, messageId, to: textOf(messageData.to), subject: messageData.subject ?? '', at: new Date().toISOString()
  }
  activeFilings.add(filing.id)
  book.filings = [...book.filings, filing]
  const entry = book.sends.find((s) => s.messageId === messageId)
  if (entry) Object.assign(entry, { state: 'done', answer: { success: true, messageId, ...answer } })
  trySave()
  return Promise.resolve()
    .then(() => deliveryDeps.saveSent(acct, messageData, { messageId, date, raw }))
    .catch((err) => {
      console.error('[send] saving the Sent copy failed:', err?.message)
      return false
    })
    .then((saved) => finishFiling(filing, saved))
}

export async function recoverFilings() {
  for (const filing of book.filings.filter((f) => !activeFilings.has(f.id))) {
    activeFilings.add(filing.id)
    if (!accountOf(filing.account)) { finishFiling(filing, true); continue }
    try {
      finishFiling(filing, await wasSent(filing.account, filing.messageId))
    } catch {
      activeFilings.delete(filing.id)
    }
  }
}

export class SendUnsure extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SendUnsure'
    this.status = 409
    this.code = code
  }
}

const unknownOutcome = (cause) => new SendUnsure('send_unknown',
  `The connection was lost while this message was being sent${cause ? ` (${describeSendError(cause)})` : ''}. It may already have been sent, so it was not sent again. Check with the recipient before you send it again.`)

const olderVersionSent = () => new SendUnsure('already_sent',
  'An earlier version of this message was already sent. This version was not sent.')

const orNull = (value) => (Array.isArray(value) && value.length === 0 ? null : value || null)

export function digestOf(acct, body) {
  const files = Array.isArray(body.attachments) ? body.attachments.map((a) => [a.filename, a.content, a.contentType]) : null
  const parts = [acct.email, body.from, body.to, body.cc, body.bcc, body.subject, body.body, body.bodyHtml, body.scheduled, body.inReplyTo, body.references, files, body.pgp, body.smime]
  return createHash('sha256').update(JSON.stringify(parts.map(orNull))).digest('hex')
}

function prune(now) {
  const cutoff = now - SENDS_KEEP_MS
  const kept = book.sends.filter((s) => Date.parse(s.at) >= cutoff || liveOf(s.messageId)?.status === 'pending')
  if (kept.length === book.sends.length) return
  book.sends = kept
  if (Date.parse(book.since) < cutoff) book.since = new Date(cutoff).toISOString()
}

const forget = (id) => { book.sends = book.sends.filter((s) => s.id !== id) }

const liveOf = (messageId) => state.scheduledMessages.find((m) => m.messageId === messageId && !m.replacedBy)

const waitingAnswer = (m) => (m.undo ? { success: true, scheduledId: m.id, sendAt: m.scheduled } : { success: true, scheduled: true })

const LIVE_OUTCOME = { failed: 'not-sent', unknown: 'unknown' }

async function outcomeOf(entry) {
  if (entry.state === 'done' && !entry.answer?.queued) return 'sent'
  const live = liveOf(entry.messageId)
  if (live?.status === 'pending') return live.sendingAt ? 'sending' : 'waiting'
  if (LIVE_OUTCOME[live?.status]) return LIVE_OUTCOME[live.status]
  if (entry.state === 'done') return 'sent'
  if (live?.status !== 'sent') {
    if (entry.state === 'held') return 'not-sent'
    if (!(await wasSent(entry.account, entry.messageId).catch(() => false))) return 'unknown'
  }
  Object.assign(entry, { state: 'done', answer: { success: true, messageId: entry.messageId } })
  trySave()
  return 'sent'
}

export function noteDiscarded({ messageId, status }) {
  const entry = book.sends.find((s) => s.messageId === messageId && (s.state !== 'done' || s.answer?.queued))
  if (!entry) return
  entry.state = status === 'unknown' ? 'unknown' : 'held'
  save()
}

const inProgress = new Set()
export const isBeingReplaced = (msg) => inProgress.has(msg.replacedBy)

function setAside(oldId, newId) {
  const waiting = state.scheduledMessages.filter((m) => m.replacedBy === oldId || (m.messageId === oldId && m.status !== 'sent' && !m.sendingAt && !m.replacedBy))
  if (!waiting.length) return
  for (const m of waiting) m.replacedBy = newId
  saveScheduled()
}

export function settleReplaced() {
  const settled = state.scheduledMessages.filter((m) => m.replacedBy && !inProgress.has(m.replacedBy))
  const gone = new Set()
  let changed = false
  for (const m of settled) {
    const entry = book.sends.find((s) => s.messageId === m.replacedBy)
    if (entry?.state === 'done' || liveOf(m.replacedBy)) gone.add(m)
    else if (!entry || entry.state === 'held') delete m.replacedBy
    else if (m.status === 'unknown') continue
    else Object.assign(m, { status: 'unknown', lastError: 'This version was held back, because a newer version of it may already have been sent' })
    changed = true
  }
  if (!changed) return
  state.scheduledMessages = state.scheduledMessages.filter((m) => !gone.has(m))
  try {
    saveScheduled()
  } catch (err) {
    console.error('[send] could not save scheduled.json (keeping the state in memory):', err?.message)
  }
  deliveriesChanged()
}

const startedBefore = (attemptedAt) => {
  const at = Date.parse(attemptedAt)
  return Number.isFinite(at) && at < Date.parse(book.since)
}

const notWritten = (err) => new Error(`The message was not sent, because Leoposta could not write to its data directory: ${err?.message}`)

async function earlierAnswer(known, digest, resend) {
  const outcome = await outcomeOf(known)
  if (known.digest === digest) {
    if (outcome === 'sent') return known.answer
    if (outcome === 'waiting' || outcome === 'sending') return waitingAnswer(liveOf(known.messageId))
  }
  if (resend || outcome === 'not-sent' || outcome === 'waiting') return null
  throw outcome === 'unknown' ? unknownOutcome() : olderVersionSent()
}

async function attempt(request, work) {
  const { id, digest, attemptedAt, resend, from } = request
  const known = book.sends.find((s) => s.id === id)
  if (known) {
    const answer = await earlierAnswer(known, digest, resend)
    if (answer) return answer
  } else if (!resend && startedBefore(attemptedAt)) throw unknownOutcome()

  const messageId = known?.digest === digest ? known.messageId : newMessageId(from)
  inProgress.add(messageId)
  try {
    return await deliver(request, known, messageId, work)
  } finally {
    inProgress.delete(messageId)
    settleReplaced()
  }
}

async function deliver({ id, digest, acct, hold }, known, messageId, work) {
  const entry = { id, digest, account: acct.email, messageId, state: hold ? 'held' : 'started', at: new Date().toISOString() }
  const takeBack = () => {
    forget(id)
    if (known) book.sends = [...book.sends, known]
  }
  try {
    if (known) setAside(known.messageId, messageId)
    prune(Date.now())
    forget(id)
    book.sends = [...book.sends, entry]
    save()
  } catch (err) {
    takeBack()
    throw notWritten(err)
  }
  try {
    entry.answer = await work(messageId)
    if (!hold) entry.state = 'done'
    trySave()
    return entry.answer
  } catch (err) {
    if (isAmbiguousFailure(err)) {
      if (await outcomeOf(entry) === 'sent') return entry.answer
      entry.state = 'unknown'
      trySave()
      throw unknownOutcome(err)
    }
    takeBack()
    trySave()
    throw err
  }
}

const turns = new Map()

export function sendOnce(request, work) {
  const id = request.id ?? randomUUID()
  const turn = (turns.get(id) ?? Promise.resolve()).then(() => attempt({ ...request, id }, work))
  const done = turn.then(() => {}, () => {})
  turns.set(id, done)
  void done.then(() => { if (turns.get(id) === done) turns.delete(id) })
  return turn
}
