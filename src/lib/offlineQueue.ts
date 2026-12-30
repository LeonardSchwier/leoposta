import { apiFetch, getActiveAccountEmail, MailAPI } from '../api'
import { accountHeaders } from './accountHeader'
import { canSeeOtherWindows, claimForEdit, endEdit, ifNotInUse } from './outboxLock'
import { isUnsure, newSendId, TRIED_AT_AN_UNKNOWN_TIME, type UnsureCode } from './sendId'
const DB_NAME = 'leoposta-queue'
const OUTBOX = 'outbox'
const DRAFT_CLEANUP = 'draft-cleanup'
const MSGS = 'messages'
const DB_VERSION = 3

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(OUTBOX)) {
        db.createObjectStore(OUTBOX, { keyPath: 'id', autoIncrement: true })
      }
      if (!db.objectStoreNames.contains(DRAFT_CLEANUP)) db.createObjectStore(DRAFT_CLEANUP, { keyPath: 'id' })
      if (db.objectStoreNames.contains(MSGS)) db.deleteObjectStore(MSGS)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function inOutbox<T>(mode: IDBTransactionMode, ask: (store: IDBObjectStore, cleanup: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDB()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction([OUTBOX, DRAFT_CLEANUP], mode)
      const req = ask(tx.objectStore(OUTBOX), tx.objectStore(DRAFT_CLEANUP))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

export interface QueuedMessage {
  id?: number
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  bodyHtml?: string
  scheduled?: string | null
  inReplyTo?: string
  references?: string
  attachments?: Array<{ filename: string; content: string; contentType: string }>
  account?: string
  from?: string
  createdAt: string
  lastError?: string
  lastAttemptAt?: string
  sentAt?: string
  held?: boolean
  draftSaveId?: string
  sendId?: string
  attemptedAt?: string
  unsure?: UnsureCode
  resend?: boolean
}

const MAX_ERROR_LENGTH = 300

export const firstTriedAt = (m: QueuedMessage) => m.attemptedAt ?? (m.sendId ? undefined : TRIED_AT_AN_UNKNOWN_TIME)

export const QUEUE_CHANGED = 'leoposta:queue-changed'
function notifyChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(QUEUE_CHANGED))
}

export async function addQueuedMessage(msg: Omit<QueuedMessage, 'id'>): Promise<void> {
  const account = msg.account ?? getActiveAccountEmail() ?? undefined
  const row = { ...msg, sendId: msg.sendId ?? newSendId(), ...(account ? { account } : {}) }
  await inOutbox('readwrite', (store) => store.add(row))
  notifyChanged()
}

export function getQueuedMessages(): Promise<QueuedMessage[]> {
  return inOutbox<QueuedMessage[]>('readonly', (store) => store.getAll())
}

export function getQueuedMessage(id: number): Promise<QueuedMessage | undefined> {
  return inOutbox<QueuedMessage | undefined>('readonly', (store) => store.get(id))
}

async function patchQueued(id: number, patch: Partial<QueuedMessage>): Promise<boolean> {
  const found = await inOutbox('readwrite', (store) => {
    const req: IDBRequest<QueuedMessage | undefined> = store.get(id)
    req.onsuccess = () => {
      if (!req.result) return
      const next = { ...req.result, ...patch }
      store.put(Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)))
    }
    return req
  })
  return !!found
}

function recordFailure(id: number, error: string, extra: Partial<QueuedMessage> = {}): Promise<boolean> {
  return patchQueued(id, { lastError: error.slice(0, MAX_ERROR_LENGTH), lastAttemptAt: new Date().toISOString(), ...extra })
}

export async function holdQueuedMessage(id: number, held: boolean): Promise<void> {
  if (held && !(await claimForEdit(id))) throw new Error('It is open in another window or is being sent right now.')
  try {
    if (!(await patchQueued(id, { held: held || undefined })) && held) throw new Error('It is no longer in the outbox.')
  } catch (e) {
    if (held) endEdit(id)
    throw e
  } finally {
    if (!held) endEdit(id)
  }
  notifyChanged()
}

export async function releaseHeldMessages(messages?: QueuedMessage[]): Promise<void> {
  if (!canSeeOtherWindows()) return
  let released = false
  for (const m of messages ?? await getQueuedMessages()) {
    if (!m.held || m.id === undefined) continue
    const id = m.id
    await ifNotInUse(id, async () => {
      await patchQueued(id, { held: undefined })
      released = true
    })
  }
  if (released) notifyChanged()
}

export async function sendAgain(id: number): Promise<void> {
  await patchQueued(id, { unsure: undefined, resend: true })
  notifyChanged()
}

type DraftCleanup = { id: number, draftSaveId: string, account?: string }

export async function discardQueuedMessage(id: number, reason: 'discard' | 'replaced' = 'discard'): Promise<void> {
  await inOutbox('readwrite', (store, cleanup) => {
    const req: IDBRequest<QueuedMessage | undefined> = store.get(id)
    req.onsuccess = () => {
      if (!req.result) return
      const { draftSaveId, account } = req.result
      if (draftSaveId && reason === 'discard') cleanup.put({ id, draftSaveId, account })
      store.delete(id)
    }
    return req
  })
  endEdit(id)
  notifyChanged()
}

const finishDraftCleanup = (id: number) => inOutbox('readwrite', (_, cleanup) => cleanup.delete(id))

export async function flushDiscardedDrafts(): Promise<number> {
  const pending = await inOutbox<DraftCleanup[]>('readonly', (_, cleanup) => cleanup.getAll())
  let failed = 0
  for (const { id, draftSaveId, account } of pending) {
    try {
      await MailAPI.discardDraftSave(draftSaveId, account)
      await finishDraftCleanup(id)
    } catch {
      failed++
    }
  }
  return failed
}

export async function removeQueuedMessage(id: number): Promise<void> {
  await inOutbox('readwrite', (store) => store.delete(id))
  endEdit(id)
}

export async function clearQueue(): Promise<void> {
  await inOutbox('readwrite', (store, cleanup) => {
    cleanup.clear()
    return store.clear()
  })
}

export function queueCount(): Promise<number> {
  return inOutbox('readonly', (store) => store.count())
}

interface FlushResult { sent: number; failed: number; unsure?: number; rejected?: string[]; draftCleanupPending?: number }
type DeliveryTotals = Required<Omit<FlushResult, 'draftCleanupPending'>>

let flushing: Promise<FlushResult> | null = null

export function flushQueue(): Promise<FlushResult> {
  if (!flushing) {
    const locks = globalThis.navigator?.locks
    const run = locks ? Promise.resolve(locks.request('leoposta-outbox', () => doFlush())) : doFlush()
    flushing = run.finally(() => { flushing = null; notifyChanged() })
  }
  return flushing
}

async function doFlush(): Promise<FlushResult> {
  const messages = await getQueuedMessages()
  await releaseHeldMessages(messages).catch(() => {})
  const total: DeliveryTotals = { sent: 0, failed: 0, unsure: 0, rejected: [] }
  for (const listed of messages) {
    const id = listed.id!
    try {
      await ifNotInUse(id, () => sendQueued(id, total))
    } catch {
      total.failed++
    }
  }
  const { sent, failed, unsure, rejected } = total
  const draftCleanupPending = await flushDiscardedDrafts().catch(() => 1)
  return { sent, failed, ...(unsure ? { unsure } : {}), ...(rejected.length ? { rejected } : {}), ...(draftCleanupPending ? { draftCleanupPending } : {}) }
}

async function sendQueued(id: number, total: DeliveryTotals): Promise<void> {
  const msg = await getQueuedMessage(id)
  if (!msg || msg.held || msg.unsure) return
  if (msg.sentAt) return removeQueuedMessage(id)

  if (msg.draftSaveId) {
    try {
      await MailAPI.discardDraftSave(msg.draftSaveId, msg.account)
    } catch (error) {
      total.failed++
      const detail = error instanceof Error ? error.message : String(error)
      await recordFailure(id, 'Could not remove the earlier draft: ' + detail).catch(() => {})
      return
    }
  }
  const sendId = msg.sendId ?? newSendId()
  const triedBefore = firstTriedAt(msg)
  if (!await patchQueued(id, { sendId, attemptedAt: triedBefore ?? new Date().toISOString(), resend: undefined, draftSaveId: undefined })) {
    if (msg.draftSaveId) await finishDraftCleanup(id)
    return
  }

  let reason = 'Could not reach the server'
  let extra: Partial<QueuedMessage> = {}
  try {
    const res = await apiFetch('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...accountHeaders(msg.account) },
      body: JSON.stringify({
        from: msg.from,
        to: msg.to,
        cc: msg.cc,
        bcc: msg.bcc,
        subject: msg.subject,
        body: msg.body,
        bodyHtml: msg.bodyHtml,
        scheduled: msg.scheduled,
        inReplyTo: msg.inReplyTo,
        references: msg.references,
        attachments: msg.attachments ?? undefined,
        sendId,
        attemptedAt: triedBefore,
        resend: msg.resend
      })
    })
    reason = `HTTP ${res.status}`
    const data = await res.json()
    if (data.success) {
      if (Array.isArray(data.rejected)) {
        for (const address of data.rejected) if (typeof address === 'string') total.rejected.push(address)
      }
      reason = 'Sent, but it could not be removed from the outbox'
      extra = { sentAt: new Date().toISOString() }
      await removeQueuedMessage(id)
      total.sent++
      return
    }
    if (typeof data.error === 'string' && data.error.trim()) {
      reason = data.error.trim()
      extra = isUnsure(data.code) ? { unsure: data.code } : { attemptedAt: triedBefore }
    }
  } catch {
  }
  if (extra.unsure) total.unsure++
  else total.failed++
  await recordFailure(id, reason, extra).catch(() => {})
}
