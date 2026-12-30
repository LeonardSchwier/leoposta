import { writable } from 'svelte/store'
import { OfflineAPI } from '../api'

export interface OfflineDav { state: string, calendars: number, events: number, books: number, contacts: number, failed: unknown[], error: string }
export interface OfflineChange { kind: string, folder: string, uid: number, error: string }
export interface OfflineFolderUsage { path: string, messages: number, bodies: number, bytes: number, tooLarge: number }
export interface OfflineUsage { mail: number, index: number, dav: number, total: number, estimate: number, tooLarge: number, folders: OfflineFolderUsage[] }
export type OfflineScopeKind = 'all' | '12m' | '3m'
export interface OfflineScope { scope: OfflineScopeKind, skip: string[] }
export const SCOPE_LABELS: Record<OfflineScopeKind, string> = { all: 'Everything', '12m': 'The last 12 months', '3m': 'The last 3 months' }
export interface OfflineAccount {
  email: string
  state: 'waiting' | 'syncing' | 'idle' | 'error'
  paused: string
  folders: number
  messages: number
  bodies: number
  bytes: number
  usage: OfflineUsage
  messageLimit: number
  scope?: OfflineScope
  available?: string[]
  failed: { folder: string, error: string }[]
  done: boolean
  lastRun: string | null
  error: string
  dav: OfflineDav
  changes: { pending: number, failed: number, failedList: OfflineChange[] }
}
export interface Delivery { id: string, kind: 'no-copy' | 'unknown' | 'failed', account: string, to: string, subject: string, at: string }
export interface OfflineStatus { accounts: OfflineAccount[], deliveries?: Delivery[] }

const count = (n: number) => n.toLocaleString('en-US')
const plural = (n: number, one: string, many: string) => `${count(n)} ${n === 1 ? one : many}`

export const deliveryWarning = (change: OfflineChange) => change.kind === 'send' && change.error.startsWith('Sent, but ')

export function headerLine(status: OfflineStatus | null): string {
  const accounts = status?.accounts ?? []
  if (accounts.some((a) => a.paused === 'low-disk')) return 'Copy paused: not enough free disk space'
  const copying = accounts.find((a) => a.state === 'syncing' && !a.done)
  if (copying) return copying.messages > 0 ? `Copying mail: ${count(copying.bodies)} of ${count(copying.messages)}` : 'Copying mail…'
  if (accounts.some((a) => a.dav.state === 'syncing')) return 'Copying calendars and contacts…'
  const pending = accounts.reduce((sum, a) => sum + a.changes.pending, 0)
  if (pending > 0) return `${count(pending)} ${pending === 1 ? 'change waits' : 'changes wait'} for the server`
  const failed = accounts.reduce((sum, a) => sum + a.changes.failed, 0)
  if (accounts.some(a => a.changes.failedList.some(deliveryWarning))) return 'Check delivery details in Offline preferences'
  if (failed > 0) return `${count(failed)} ${failed === 1 ? 'change' : 'changes'} could not be sent`
  return ''
}

export function scopeOf(a: OfflineAccount): OfflineScope {
  return a.scope ?? { scope: 'all', skip: [] }
}

export function isInbox(path: string): boolean {
  return path.toUpperCase() === 'INBOX'
}

export function withFolder(skip: string[], path: string, copied: boolean): string[] {
  const rest = skip.filter((p) => p !== path)
  return copied || isInbox(path) ? rest : [...rest, path].sort()
}

export function scopeHint(s: OfflineScope): string {
  const parts: string[] = []
  if (s.scope !== 'all') parts.push(`Mail older than ${s.scope === '12m' ? '12' : '3'} months is not kept on this computer`)
  if (s.skip.length > 0) parts.push(`${plural(s.skip.length, 'folder is', 'folders are')} not copied`)
  if (parts.length === 0) return ''
  return `${parts.join('. ')}. It stays on the mail server, and is removed from the copy at the next sync.`
}

export function bytesLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${value.toFixed(1)} ${units[unit]}`
}

export function storageLines(a: OfflineAccount): { used: string, estimate: string, tooLarge: string } {
  const u = a.usage
  const used = u.total === 0 ? 'Nothing copied yet' : `${bytesLabel(u.total)} (mail ${bytesLabel(u.mail)}, search index and lists ${bytesLabel(u.index)}, calendars and contacts ${bytesLabel(u.dav)})`
  const estimate = u.estimate === 0 || (a.done && u.tooLarge === 0 && a.bodies >= a.messages) ? '' : `The mailbox on the server is about ${bytesLabel(u.estimate)}; the copy needs about that much disk space`
  const tooLarge = u.tooLarge === 0 ? '' : `${plural(u.tooLarge, 'message', 'messages')} over ${bytesLabel(a.messageLimit)} ${u.tooLarge === 1 ? 'is' : 'are'} kept without ${u.tooLarge === 1 ? 'its' : 'their'} body; ${u.tooLarge === 1 ? 'it' : 'they'} can be read while online`
  return { used, estimate, tooLarge }
}

export function parseStatusEvents(text: string): { statuses: OfflineStatus[], rest: string } {
  const parts = text.split('\n\n')
  const rest = parts.pop() ?? ''
  const statuses: OfflineStatus[] = []
  for (const part of parts) {
    const line = part.split('\n').find((l) => l.startsWith('data: '))
    if (!line) continue
    try {
      const parsed = JSON.parse(line.slice(6))
      if (parsed && Array.isArray(parsed.accounts)) statuses.push(parsed)
    } catch {
      continue
    }
  }
  return { statuses, rest }
}

export function accountLines(a: OfflineAccount): { mail: string, dav: string, problems: string[] } {
  const where = `${plural(a.messages, 'message', 'messages')} in ${plural(a.folders, 'folder', 'folders')}`
  let mail: string
  if (a.paused === 'user') mail = a.messages === 0 ? 'Paused. Nothing is copied while it is paused' : `Paused: ${count(a.bodies)} of ${count(a.messages)} messages copied (${bytesLabel(a.bytes)})`
  else if (a.paused === 'low-disk') mail = `Paused: not enough free disk space. ${count(a.bodies)} of ${count(a.messages)} messages copied (${bytesLabel(a.bytes)})`
  else if (a.state === 'error') mail = `Could not copy: ${a.error}`
  else if (a.state === 'syncing' && !a.done) mail = `Copying: ${count(a.bodies)} of ${count(a.messages)} messages in ${plural(a.folders, 'folder', 'folders')} (${bytesLabel(a.bytes)} so far)`
  else if (a.messages === 0 && a.folders === 0) mail = 'Not copied yet'
  else mail = `${where}, ${a.bodies >= a.messages ? 'all copied' : `${count(a.bodies)} copied`} (${bytesLabel(a.bytes)})`
  const d = a.dav
  const dav = d.state === 'off'
    ? 'No CalDAV/CardDAV server set up'
    : d.state === 'error'
      ? `Could not copy: ${d.error}`
      : `${plural(d.calendars, 'calendar', 'calendars')} with ${plural(d.events, 'event', 'events')}, ${plural(d.books, 'address book', 'address books')} with ${plural(d.contacts, 'contact', 'contacts')}`
  return { mail, dav, problems: a.failed.map((f) => `${f.folder}: ${f.error}`) }
}

export const CHANGE_LABEL: Record<string, string> = {
  flags: 'Mark or star a message', move: 'Move a message', delete: 'Delete a message',
  'folder-create': 'Create a folder', 'folder-rename': 'Rename a folder', 'folder-delete': 'Delete a folder',
  send: 'Send a message',
  'draft-save': 'Save a draft', 'draft-discard': 'Discard a draft',
  'dav-put': 'Save an event or contact', 'dav-delete': 'Delete an event or contact',
}

export function newFailureNotice(seen: Set<string>, status: OfflineStatus | null): string {
  const fresh: OfflineChange[] = []
  const counts = new Map<string, number>()
  for (const account of status?.accounts ?? []) {
    for (const change of account.changes.failedList) {
      const base = `${account.email}|${change.kind}|${change.folder}|${change.uid}|${change.error}`
      const n = (counts.get(base) ?? 0) + 1
      counts.set(base, n)
      const key = `${base}#${n}`
      if (seen.has(key)) continue
      seen.add(key)
      fresh.push(change)
    }
  }
  if (fresh.length === 0) return ''
  const warning = fresh.find(deliveryWarning)
  if (warning) return fresh.length === 1 ? warning.error : `${warning.error} · Review ${fresh.length} changes in Offline preferences`
  const first = fresh[0]
  const what = CHANGE_LABEL[first.kind] ?? first.kind
  const where = first.folder ? ` in ${first.folder}` : ''
  if (fresh.length === 1) return `${what}${where} could not be sent: ${first.error}`
  return `${count(fresh.length)} changes could not be sent. ${what}${where}: ${first.error}`
}

export const offlineStatus = writable<OfflineStatus | null>(null)

let running: AbortController | null = null

export function connectOfflineStatus(): void {
  if (running) return
  const controller = new AbortController()
  running = controller
  void (async () => {
    try {
      const res = await OfflineAPI.events(controller.signal)
      if (!res.ok || !res.body) return
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        const parsed = parseStatusEvents(buffer + decoder.decode(value, { stream: true }))
        buffer = parsed.rest
        for (const status of parsed.statuses) offlineStatus.set(status)
      }
    } catch {
      return
    } finally {
      if (running === controller) running = null
    }
  })()
}

export function disconnectOfflineStatus(): void {
  running?.abort()
  running = null
}
