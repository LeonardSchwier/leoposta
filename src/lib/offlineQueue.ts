import { apiFetch, getActiveAccountEmail } from '../api'
import { accountHeaders } from './accountHeader'
import { readLocal } from './activeAccountMemory'
const DB_NAME = 'leoposta-queue'
const OUTBOX = 'outbox'
const MSGS = 'messages'
const DB_VERSION = 1

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(OUTBOX)) {
        db.createObjectStore(OUTBOX, { keyPath: 'id', autoIncrement: true })
      }
      if (!db.objectStoreNames.contains(MSGS)) {
        db.createObjectStore(MSGS, { keyPath: 'key' })
      }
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

let flushing: Promise<{ sent: number; failed: number }> | null = null

export function flushQueue(): Promise<{ sent: number; failed: number }> {
  if (!flushing) flushing = doFlush().finally(() => { flushing = null; notifyChanged() })
  return flushing
}

async function doFlush(): Promise<{ sent: number; failed: number }> {
  const messages = await getQueuedMessages()
  let sent = 0
  let failed = 0

  for (const listed of messages) {
    const msg = await getQueuedMessage(listed.id!).catch(() => listed)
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

  return { sent, failed }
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

export interface CachedMessage {
  key: string
  account: string
  folder: string
  id: string
  message: any
  full: boolean
  fetchedAt: number
}

function normalizeAccount(account: string | null | undefined): string {
  return typeof account === 'string' ? account.trim().toLowerCase() : ''
}

export function cacheScope(account?: string | null): string {
  return account !== undefined ? normalizeAccount(account) : normalizeAccount(getActiveAccountEmail())
}

export function cacheReadScope(account?: string | null): string {
  return normalizeAccount(account) || normalizeAccount(getActiveAccountEmail()) || normalizeAccount(readLocal()?.email)
}

export function cacheKey(folder: string, id: string, account: string): string {
  return `${normalizeAccount(account)}\u0000${folder}:${id}`
}

function readAll(db: IDBDatabase): Promise<CachedMessage[]> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(MSGS, 'readonly').objectStore(MSGS).getAll()
    req.onsuccess = () => resolve(req.result as CachedMessage[])
    req.onerror = () => reject(req.error)
  })
}

export async function putMessageCache(
  entry: Pick<CachedMessage, 'folder' | 'id' | 'message' | 'full'>,
  account?: string | null
): Promise<void> {
  const scope = cacheScope(account)
  if (!scope) return
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MSGS, 'readwrite')
    tx.objectStore(MSGS).put({
      ...entry, account: scope, key: cacheKey(entry.folder, entry.id, scope), fetchedAt: Date.now()
    })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function getMessageCache(folder: string, id: string, account?: string | null): Promise<CachedMessage | undefined> {
  const scope = cacheReadScope(account)
  if (!scope) return undefined
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(MSGS, 'readonly').objectStore(MSGS).get(cacheKey(folder, id, scope))
    req.onsuccess = () => {
      const hit = req.result as CachedMessage | undefined
      resolve(hit && hit.account === scope ? hit : undefined)
    }
    req.onerror = () => reject(req.error)
  })
}

function deleteEntries(db: IDBDatabase, doomed: (e: CachedMessage) => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MSGS, 'readwrite')
    const store = tx.objectStore(MSGS)
    const req = store.getAll()
    req.onsuccess = () => {
      for (const e of req.result as CachedMessage[]) if (doomed(e)) store.delete(e.key)
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function clearMessageCache(folder?: string, account?: string | null): Promise<void> {
  const db = await openDB()
  if (folder === undefined) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(MSGS, 'readwrite')
      tx.objectStore(MSGS).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }
  const scope = cacheScope(account)
  if (!scope) return
  return deleteEntries(db, e => e.account === scope && e.folder === folder)
}

export async function clearAccountCache(account: string): Promise<void> {
  const scope = normalizeAccount(account)
  if (!scope) return
  return deleteEntries(await openDB(), e => e.account === scope)
}

const FULL_ONLY_FIELDS = ['body', 'bodyHtml', 'pgp', 'attachments', 'cc', 'bcc', 'headers']

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function mergeStoredFull(prev: Partial<CachedMessage> | undefined, row: CachedMessage, scope: string): CachedMessage {
  if (!prev || prev.account !== scope || prev.full !== true || !isPlainObject(prev.message) || !isPlainObject(row.message)) return row
  if (prev.message.fromAddress !== row.message.fromAddress || prev.message.date !== row.message.date) return row
  const message: Record<string, unknown> = { ...row.message }
  for (const [k, v] of Object.entries(prev.message)) {
    if (FULL_ONLY_FIELDS.includes(k) || !(k in message)) message[k] = v
  }
  return { ...row, message, full: true }
}

export async function cacheFolderList(folder: string, messages: any[], account?: string | null): Promise<void> {
  const scope = cacheScope(account)
  if (!scope) return
  const db = await openDB()
  const now = Date.now()
  const rows: CachedMessage[] = messages.map(m => ({
    key: cacheKey(folder, m.id, scope),
    account: scope,
    folder,
    id: m.id,
    message: m,
    full: false,
    fetchedAt: now
  }))
  const fresh = new Set(rows.map(r => r.key))
  return new Promise((resolve, reject) => {
    const tx = db.transaction(MSGS, 'readwrite')
    const store = tx.objectStore(MSGS)
    const req = store.getAll()
    req.onsuccess = () => {
      const stored = new Map<string, Partial<CachedMessage>>()
      for (const e of req.result as Partial<CachedMessage>[]) {
        const legacy = typeof e.account !== 'string'
        const stale = e.account === scope && e.folder === folder && !fresh.has(e.key as string)
        if (legacy || stale) store.delete(e.key as string)
        else if (typeof e.key === 'string') stored.set(e.key, e)
      }
      for (const r of rows) store.put(mergeStoredFull(stored.get(r.key), r, scope))
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

export async function cachedMessagesForFolder(folder: string, account?: string | null): Promise<any[]> {
  const scope = cacheReadScope(account)
  if (!scope) return []
  const all = await readAll(await openDB())
  return all
    .filter(e => e.account === scope && e.folder === folder && isPlainObject(e.message))
    .sort(newestFirst)
    .map(c => c.message)
}

function messageTime(e: CachedMessage): number {
  const t = typeof e.message.date === 'string' ? Date.parse(e.message.date) : NaN
  return Number.isFinite(t) ? t : -Infinity
}

function uidOf(e: CachedMessage): number {
  const n = Number.parseInt(String(e.id), 10)
  return Number.isFinite(n) ? n : 0
}

function newestFirst(a: CachedMessage, b: CachedMessage): number {
  const ta = messageTime(a)
  const tb = messageTime(b)
  if (ta !== tb) return ta < tb ? 1 : -1
  return uidOf(b) - uidOf(a) || b.fetchedAt - a.fetchedAt
}
