import { isKeptMove, calendarDraftRevision } from './davOps.js'
import { hrefKey, sameHref } from '../dav.js'
import { readTasks } from '../todos.js'
import { listedKey } from './davSync.js'
import fs from 'node:fs'
import { messageView, headOfEntry } from '../messageView.js'
import { toFolderEntry } from '../folders.js'
import { expandForRange, boundToMs } from '../ics.js'
import { parseCard } from '../vcf.js'
import { trimEndChar } from '../trim.js'

const CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ETIMEOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE',
  'NoConnection', 'EConnectionClosed', 'password_locked',
])
const TEXT = /connection (closed|not available|timeout)|socket (closed|hang up|was closed)|unexpected close|getaddrinfo|network is unreachable/i
const HEADER_LIMIT = 256 * 1024

export function isUnreachable(err) {
  if (!err) return false
  if (err.authenticationFailed || err.responseStatus) return false
  return CODES.has(err.code) || TEXT.test(String(err.message || ''))
}

export function copyList(store, { folder, limit, offset, ascending }) {
  if (!store.getFolder(folder)) return null
  const page = store.listMessages(folder, limit, offset, ascending)
  return { messages: page.messages, unreadCount: page.unreadCount, ruleActions: 0, total: page.total, offline: true }
}

export function copySource(store, folder, uid) {
  const row = store.message(folder, uid)
  if (!row || !row.raw_path) return null
  try { return fs.readFileSync(row.raw_path) } catch { return null }
}

export async function copyMessage(store, { folder, uid, acct }) {
  const entry = store.entry(folder, uid)
  if (!entry) return { status: 404, error: 'message_not_found' }
  const source = copySource(store, folder, uid)
  if (!source) return { status: 503, code: 'offline_not_copied', error: 'This message has not been copied to this computer yet, and the mail server cannot be reached.' }
  const view = await messageView({ head: headOfEntry(entry), source, flags: entry.flags, acct, folder, uid })
  return { ...view, offline: true }
}

export function markSeenInCopy(store, folder, uid) {
  const entry = store.entry(folder, uid)
  if (!entry || entry.flags.includes('\\Seen')) return false
  store.transaction(() => {
    store.applyFlags(folder, uid, ['\\Seen'], [])
    store.enqueue({ kind: 'flags', folder, uid, payload: { add: ['\\Seen'], remove: [] } })
  })
  return true
}

export function copyHeaders(store, folder, uid) {
  const source = copySource(store, folder, uid)
  if (!source) return null
  const end = source.indexOf('\r\n\r\n')
  const head = end < 0 ? source : source.subarray(0, end + 4)
  return { headers: head.subarray(0, HEADER_LIMIT).toString('utf-8'), truncated: head.length > HEADER_LIMIT, offline: true }
}

export function copyFolders(store) {
  return store.folderList().map((f) => {
    const d = f.delimiter || '/'
    const parts = f.path.split(d)
    return toFolderEntry({
      path: f.path,
      name: parts[parts.length - 1],
      parentPath: parts.length > 1 ? parts.slice(0, -1).join(d) : null,
      delimiter: f.delimiter,
      specialUse: f.specialUse,
      status: { messages: f.messages, unseen: f.unseen },
    })
  })
}

export function copySearch(store, { folder, q, limit, ascending }) {
  const messages = store.searchEntries(folder, q, limit, ascending)
  return { messages, total: messages.length, offline: true }
}

const NO_ETAG = ''

function lastName(href) {
  const seg = trimEndChar(String(href), '/').split('/').pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

function listed(store, kind) {
  const list = store.collections(kind)
  return list.length || store.getMeta(listedKey(kind)) ? list : null
}

export function copyCalendars(store) {
  const list = listed(store, 'calendar')
  if (!list) return null
  return {
    configured: true,
    calendars: list.map((c) => ({ href: c.href, displayname: c.name || lastName(c.href), etag: NO_ETAG, resourcetype: ['collection', 'calendar'] })),
    offline: true,
  }
}

export function copyTaskLists(store) {
  const list = listed(store, 'task')
  if (!list) return null
  return { configured: true, lists: list.map((c) => ({ href: c.href, name: c.name || lastName(c.href) })), offline: true }
}

export function copyTasks(store, { list }) {
  if (!store.collections('task').some((c) => c.href === list)) return null
  return { ...readTasks(store.davObjects('task', list).map((o) => ({ href: o.href, etag: o.etag, ics: o.data }))), offline: true }
}

export function copyBooks(store) {
  const list = listed(store, 'card')
  if (!list) return null
  return {
    configured: true,
    addressBooks: list.map((c) => ({ href: c.href, displayname: c.name || lastName(c.href), etag: NO_ETAG, resourcetype: ['collection', 'addressbook'] })),
    offline: true,
  }
}

function calendarEvents(objects, { calendar, start, end }) {
  const rangeStart = boundToMs(start)
  const rangeEnd = boundToMs(end, true)
  const events = []
  for (const o of objects) {
    const draftRevision = calendarDraftRevision(o.data)
    for (const ev of expandForRange(o.data, rangeStart, rangeEnd)) {
      events.push({ ...ev, uid: ev.uid || lastName(o.href).replace(/\.ics$/i, ''), etag: o.verified ? o.etag : '', href: o.href, calendar, ics: o.data, draftRevision })
    }
  }
  return events
}

export function copyEvents(store, query) {
  if (!store.collections('calendar').some((c) => c.href === query.calendar)) return null
  return { events: calendarEvents(store.davObjects('calendar', query.calendar), query), offline: true }
}

export function eventOverlay(store, query) {
  const pending = new Map()
  const kept = store.failedOps().filter(isKeptMove)
  for (const op of [...kept, ...store.pending()]) {
    if ((op.kind === 'dav-put' || op.kind === 'dav-delete') && op.payload.type === 'calendar' && sameHref(op.folder, query.calendar)) {
      pending.set(hrefKey(op.payload.href), op)
    }
  }
  if (!pending.size) return null
  const puts = [...pending.values()].filter((op) => op.kind === 'dav-put').map((op) => op.payload)
  const local = calendarEvents(puts, query)
  return (events) => ({ events: events.filter((ev) => !pending.has(hrefKey(ev.href))).concat(local) })
}

export function copyContacts(store, { book, q }) {
  if (!store.collections('card').some((c) => c.href === book)) return null
  const contacts = store.davObjects('card', book).map((o) => {
    const card = parseCard(o.data)
    const fallbackId = lastName(o.href).replace(/\.vcf$/i, '')
    return { ...card, uid: card.uid || fallbackId, name: card.name || card.email || fallbackId || '(unknown)', vcf: o.data, href: o.href, etag: o.etag, bookUri: book }
  })
  let filtered = contacts
  if (typeof q === 'string' && q.trim()) {
    const lq = q.trim().toLowerCase()
    filtered = contacts.filter((c) =>
      c.name.toLowerCase().includes(lq) ||
      c.emails.some((e) => e.toLowerCase().includes(lq)) ||
      (c.org || '').toLowerCase().includes(lq) ||
      c.phones.some((p) => p.includes(lq)))
  }
  filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name))
  return { contacts: filtered, total: contacts.length, offline: true }
}
