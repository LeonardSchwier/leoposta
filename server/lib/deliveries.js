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
  const kept = book.sends.filter((s) => Date.parse(s.at) >= cutoff)
  if (kept.length === book.sends.length) return
  book.sends = kept
  if (Date.parse(book.since) < cutoff) book.since = new Date(cutoff).toISOString()
}

const forget = (id) => { book.sends = book.sends.filter((s) => s.id !== id) }

function answerFrom(entry) {
  const waiting = state.scheduledMessages.find((m) => m.messageId === entry.messageId)
  if (!waiting) return null
  return waiting.undo ? { success: true, scheduledId: waiting.id, sendAt: waiting.scheduled } : { success: true, scheduled: true }
}

function withdrawHeld(messageId) {
  const held = state.scheduledMessages.find((m) => m.messageId === messageId && m.status === 'pending' && !m.sendingAt)
  if (held) saveScheduled(state.scheduledMessages.filter((m) => m !== held))
  return !!held
}

async function settle(entry) {
  if (entry.state === 'done') return true
  const held = answerFrom(entry)
  const found = held || await wasSent(entry.account, entry.messageId).catch(() => false)
  if (!found) return false
  Object.assign(entry, { state: 'done', answer: held || { success: true, messageId: entry.messageId } })
  trySave()
  return true
}

const startedBefore = (attemptedAt) => {
  const at = Date.parse(attemptedAt)
  return Number.isFinite(at) && at < Date.parse(book.since)
}

async function attempt({ id, digest, attemptedAt, resend, acct, from }, work) {
  const known = book.sends.find((s) => s.id === id)
  const same = known?.digest === digest
  if (known && await settle(known)) {
    if (same) return known.answer
    if (!withdrawHeld(known.messageId) && !resend) throw olderVersionSent()
  } else if (!resend && (known || startedBefore(attemptedAt))) throw unknownOutcome()

  prune(Date.now())
  forget(id)
  const entry = { id, digest, account: acct.email, messageId: same ? known.messageId : newMessageId(from), state: 'started', at: new Date().toISOString() }
  book.sends = [...book.sends, entry]
  try {
    save()
  } catch (err) {
    forget(id)
    if (known) book.sends = [...book.sends, known]
    throw new Error(`The message was not sent, because Leoposta could not write to its data directory: ${err?.message}`)
  }
  try {
    entry.answer = await work(entry.messageId)
    entry.state = 'done'
    trySave()
    return entry.answer
  } catch (err) {
    if (isAmbiguousFailure(err)) {
      if (await settle(entry)) return entry.answer
      entry.state = 'unknown'
      trySave()
      throw unknownOutcome(err)
    }
    forget(id)
    if (known) book.sends = [...book.sends, known]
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
