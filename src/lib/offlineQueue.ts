import { apiFetch, getActiveAccountEmail } from '../api'
import { accountHeaders } from './accountHeader'
const DB_NAME = 'leoposta-queue'
const OUTBOX = 'outbox'
const MSGS = 'messages'
const DB_VERSION = 2

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(OUTBOX)) {
        db.createObjectStore(OUTBOX, { keyPath: 'id', autoIncrement: true })
      }
      if (db.objectStoreNames.contains(MSGS)) db.deleteObjectStore(MSGS)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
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
}

const MAX_ERROR_LENGTH = 300

export const QUEUE_CHANGED = 'leoposta:queue-changed'
function notifyChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(QUEUE_CHANGED))
}

export async function addQueuedMessage(msg: Omit<QueuedMessage, 'id'>): Promise<void> {
  const account = msg.account ?? getActiveAccountEmail() ?? undefined
  if (account) msg = { ...msg, account }
  const db = await openDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite')
    tx.objectStore(OUTBOX).add(msg)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  notifyChanged()
}

export async function getQueuedMessages(): Promise<QueuedMessage[]> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readonly')
    const req = tx.objectStore(OUTBOX).getAll()
    req.onsuccess = () => resolve(req.result as QueuedMessage[])
    req.onerror = () => reject(req.error)
  })
}

export async function getQueuedMessage(id: number): Promise<QueuedMessage | undefined> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readonly')
    const req = tx.objectStore(OUTBOX).get(id)
    req.onsuccess = () => resolve(req.result as QueuedMessage | undefined)
    req.onerror = () => reject(req.error)
  })
}

async function recordFailure(id: number, error: string, extra: Partial<QueuedMessage> = {}): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    const req = store.get(id)
    req.onsuccess = () => {
      const current = req.result as QueuedMessage | undefined
      if (current) {
        store.put({ ...current, lastError: error.slice(0, MAX_ERROR_LENGTH), lastAttemptAt: new Date().toISOString(), ...extra })
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function holdQueuedMessage(id: number, held: boolean): Promise<void> {
  const db = await openDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite')
    const store = tx.objectStore(OUTBOX)
    const req = store.get(id)
    req.onsuccess = () => {
      const current = req.result as QueuedMessage | undefined
      if (!current) return
      const next = { ...current }
      if (held) next.held = true
      else delete next.held
      store.put(next)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
  notifyChanged()
}

export async function releaseHeldMessages(): Promise<void> {
  for (const m of await getQueuedMessages()) {
    if (m.held && m.id !== undefined) await holdQueuedMessage(m.id, false)
  }
}

export async function discardQueuedMessage(id: number): Promise<void> {
  await removeQueuedMessage(id)
  notifyChanged()
}

export async function removeQueuedMessage(id: number): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite')
    tx.objectStore(OUTBOX).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function clearQueue(): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readwrite')
    tx.objectStore(OUTBOX).clear()
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

interface FlushResult { sent: number; failed: number; rejected?: string[] }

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
  const rejected: string[] = []
  let sent = 0
  let failed = 0

  for (const listed of messages) {
    let msg
    try {
      msg = await getQueuedMessage(listed.id!)
    } catch {
      failed++
      continue
    }
    if (!msg) continue
    if (msg.held) continue
    if (msg.sentAt) {
      try {
        await removeQueuedMessage(msg.id!)
      } catch {
        failed++
      }
      continue
    }
    let reason = 'Could not reach the server'
    let extra: Partial<QueuedMessage> = {}
    try {
      const payload = {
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
        attachments: msg.attachments ?? undefined
      }
      const res = await apiFetch('/api/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...accountHeaders(msg.account)
        },
        body: JSON.stringify(payload)
      })
      reason = `HTTP ${res.status}`
      const data = await res.json()
      if (data.success) {
        if (Array.isArray(data.rejected)) {
          for (const address of data.rejected) if (typeof address === 'string') rejected.push(address)
        }
        reason = 'Sent, but it could not be removed from the outbox'
        extra = { sentAt: new Date().toISOString() }
        await removeQueuedMessage(msg.id!)
        sent++
        continue
      }
      if (typeof data.error === 'string' && data.error.trim()) reason = data.error.trim()
    } catch {
    }
    failed++
    await recordFailure(msg.id!, reason, extra).catch(() => {})
  }

  return { sent, failed, ...(rejected.length ? { rejected } : {}) }
}

export async function queueCount(): Promise<number> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX, 'readonly')
    const req = tx.objectStore(OUTBOX).count()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
