import type { Meeting } from '../lib/meeting'
import { attachmentPath, decryptedAttachmentPath } from '../lib/attachmentDownload'
import { accountHeaders } from '../lib/accountHeader'
import { ownerOf, uidOf } from '../lib/mailRef'
import type { Invitation, StoredCopy, Partstat } from '../lib/invitation'
import { contactsFirst } from '../lib/addressBooks'
import type { MailMessage, MailAccount, Folder } from '../store'
import type { HealthCheck } from '../lib/health'
import type { OutboundAttachment } from '../lib/attachments'

export const API_BASE = import.meta.env.VITE_API_URL || ''
const API_TOKEN: string =
  (globalThis as { __LEOPOSTA_DESKTOP_TOKEN__?: string }).__LEOPOSTA_DESKTOP_TOKEN__ || ''
export const hasShellToken = API_TOKEN !== ''
const withToken = (url: string) => (API_TOKEN ? `${url}?token=${encodeURIComponent(API_TOKEN)}` : url)

let activeAccountEmail: string | null = null
export function setActiveAccountEmail(email: string | null) {
  activeAccountEmail = email
}
export function getActiveAccountEmail(): string | null {
  return activeAccountEmail
}

function authHeaders(extra: HeadersInit = {}): Record<string, string> {
  const h = new Headers({ 'Content-Type': 'application/json', ...(API_TOKEN ? { 'x-leoposta-token': API_TOKEN } : { 'x-leoposta-client': '1' }) })
  for (const [key, value] of Object.entries(accountHeaders(activeAccountEmail))) h.set(key, value)
  new Headers(extra).forEach((value, key) => h.set(key, value))
  return Object.fromEntries(h)
}

function send(url: string, init: RequestInit): Promise<Response> {
  const segment = /\/message\/([^/?]+)/.exec(url)?.[1] ?? ''
  const id = decodeURIComponent(segment)
  const owner = ownerOf(id)
  if (!owner) return fetch(url, { ...init, headers: authHeaders(init.headers) })
  return fetch(url.replace(`/message/${segment}`, `/message/${encodeURIComponent(uidOf(id))}`), { ...init, headers: authHeaders({ ...init.headers, ...accountHeaders(owner) }) })
}

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return send(input, init)
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message)
    this.name = 'ApiError'
  }
}

async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await send(`${API_BASE}/api${path}`, options)
  if (!res.ok) {
    const err: { error?: string, code?: string } = await res.json().catch(() => ({ error: res.statusText }))
    if (res.status === 401 && err.error === 'unauthorized') throw new ApiError('This browser is no longer signed in. Reload the page to sign in again.', 401)
    throw new ApiError(err.error || `API error ${res.status}`, res.status, err.code)
  }
  return res.json()
}

export interface QueuedResult { success?: boolean, queued?: boolean }
export interface MessageListResponse { messages?: MailMessage[], total?: number, offline?: boolean, ruleActions?: number }
export interface ScheduledListItem {
  id: string
  to: string | string[] | null
  cc: string | string[] | null
  subject: string
  scheduled: string | null
  status: string
  sentAt: string | null
  attempts: number
  lastError: string | null
  nextAttemptAt: string | null
  rejected: string[]
  attachmentCount: number
}
export interface ScheduledFull {
  from?: { name?: string, address?: string }
  inReplyTo?: string
  references?: string
  html?: string
  to?: string | string[] | null
  cc?: string | string[] | null
  bcc?: string | string[] | null
  subject?: string
  text?: string
  accountId?: string
  attachments?: OutboundAttachment[]
}
export interface DamagedFile { name: string, movedTo: string, at: string }
export interface GoaAccount {
  goaId: string
  identity?: string
  providerName?: string
  providerType?: string
  hasMail?: boolean
  hasDav?: boolean
}
export interface ApiContact {
  uid: string
  name?: string
  displayName?: string
  email?: string
  emails?: string[]
  phone?: string
  phones?: string[]
  org?: string
  organization?: string
  notes?: string
  website?: string
  address?: string
  adr?: { street?: string, locality?: string, region?: string, postalCode?: string, country?: string }
  bookUri?: string
  href?: string
  vcf?: string
}
export interface EventAlarm { offset?: number, fromEnd?: boolean, at?: string }

export interface ApiEvent {
  alarms?: EventAlarm[]
  recurrenceId?: string
  uid: string
  summary: string
  start: string
  end?: string
  allDay?: boolean
  location?: string
  meeting?: Meeting
  description?: string
  attendees?: string[]
  calendar?: string
  href?: string
  recurring?: boolean
  rrule?: string
  ics?: string
  draftRevision?: string
}
export type SavePayload = Record<string, unknown>
interface RawCollections { configured?: boolean, calendars?: CollectionEntry[], addressBooks?: CollectionEntry[], offline?: boolean }
interface CollectionEntry { href?: string, uri?: string, displayname?: string, name?: string }

export interface ServerSettings {
  imap: { host: string, port: number, tls: boolean }
  smtp: { host: string, port: number, tls: boolean }
  username: string
  source: 'database' | 'dns' | 'mx'
  elsewhere: string[]
}

export const AccountAPI = {
  lookup: (email: string) => api<{ settings: ServerSettings | null }>('/autoconfig', { method: 'POST', body: JSON.stringify({ email }) }),
  list: () => api<MailAccount[]>('/accounts'),
  check: (email: string) => api<HealthCheck>(`/accounts/${encodeURIComponent(email)}/check`, { method: 'POST' }),
  add: (data: SavePayload) => api<MailAccount>('/accounts', { method: 'POST', body: JSON.stringify(data) }),
  update: (email: string, data: SavePayload) =>
    api<MailAccount>(`/accounts/${encodeURIComponent(email)}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (email: string) =>
    api<{ success?: boolean }>(`/accounts/${encodeURIComponent(email)}`, { method: 'DELETE' }),
  getActive: (): Promise<{ email: string | null }> => api('/active-account'),
  setActive: (email: string) => api<{ success?: boolean }>('/active-account', { method: 'PUT', body: JSON.stringify({ email }) }),
}

const enc = encodeURIComponent

export type ThreadEntry = MailMessage & { current: boolean }

export const MailAPI = {
  status: () => api<{ damagedFiles?: DamagedFile[], lockedPasswords?: string[] }>('/status'),
  account: () => api<Partial<MailAccount>>('/account'),
  messages: (folder: string, limit = 50, offset = 0, ascending = false) =>
    api<MessageListResponse>(`/messages?folder=${enc(folder)}&limit=${limit}${offset ? `&offset=${offset}` : ''}${ascending ? '&order=asc' : ''}`),
  messagesOf: (email: string, folder: string, limit: number, offset: number) =>
    api<MessageListResponse & { ruleActions?: number }>(`/messages?folder=${enc(folder)}&limit=${limit}${offset ? `&offset=${offset}` : ''}`, { headers: accountHeaders(email) }),
  message: (id: string, folder: string) => api<MailMessage>(`/message/${enc(id)}?folder=${enc(folder)}`),
  folders: () => api<{ folders?: Folder[] }>('/folders'),
  thread: (id: string, folder: string, signal?: AbortSignal) =>
    api<{ messages: ThreadEntry[], truncated: boolean, failed: string[] }>(`/message/${enc(id)}/thread?folder=${enc(folder)}`, { signal }),
  offlineSync: (): Promise<{ started: boolean }> => api('/offline/sync', { method: 'POST', body: '{}' }),
  search: (query: string, folder = 'INBOX', ascending = false) => api<MessageListResponse>(`/search?q=${enc(query)}&folder=${enc(folder)}${ascending ? '&order=asc' : ''}`),
  contactMail: (addresses: string[]) => api<{ messages?: MailMessage[], total?: number, failed?: string[] }>(`/contact-mail?${addresses.map((a) => `address=${enc(a)}`).join('&')}`),
  send: (data: SavePayload) => api<{ success?: boolean, rejected?: string[] }>('/send', { method: 'POST', body: JSON.stringify(data) }),
  saveDraft: (data: SavePayload, account?: string): Promise<{ success: boolean, folder: string, uid?: number, replaced?: boolean, queued?: boolean }> =>
    api('/drafts', { ...asAccount(account), method: 'POST', body: JSON.stringify(data) }),
  discardDraftSave: (saveId: string, account?: string): Promise<{ success: boolean }> =>
    api('/drafts/by-save/' + enc(saveId), { ...asAccount(account), method: 'DELETE' }),
  discardDraft: (uid: string, account?: string): Promise<{ success: boolean, discarded: boolean }> =>
    api(`/drafts/${enc(uid)}`, { ...asAccount(account), method: 'DELETE' }),
  delete: (id: string, folder: string): Promise<{ success: boolean, trashed: boolean, folder: string, uid?: number }> =>
    api(`/message/${enc(id)}?folder=${enc(folder)}`, { method: 'DELETE' }),
  move: (id: string, from: string, to: string): Promise<{ success: boolean, folder: string, uid?: number }> => api(`/message/${enc(id)}/move`, {
    method: 'POST', body: JSON.stringify({ from, to })
  }),
  moveToSpecial: (id: string, from: string, specialUse: '\\Archive' | '\\Junk' | '\\Trash' | '\\Inbox'): Promise<{ success: boolean, folder: string, uid?: number }> =>
    api(`/message/${enc(id)}/move`, { method: 'POST', body: JSON.stringify({ from, toSpecialUse: specialUse }) }),
  snooze: (id: string, folder: string, until: string): Promise<{ success: boolean, moved: boolean }> =>
    api(`/message/${enc(id)}/snooze`, { method: 'POST', body: JSON.stringify({ folder, until }) }),
  snoozedMessage: (id: string, folder: string): Promise<{ snoozed: { id: string, until: number } | null }> =>
    api(`/message/${enc(id)}/snooze?folder=${enc(folder)}`),
  wake: (recordId: string): Promise<{ success: boolean }> => api(`/snoozed/${enc(recordId)}/wake`, { method: 'POST' }),
  rawHeaders: (id: string, folder: string): Promise<{ headers: string, truncated: boolean }> =>
    api(`/message/${enc(id)}/headers?folder=${enc(folder)}`),
  setFlags: (id: string, folder: string, add: string[], remove: string[]) =>
    api<QueuedResult>(`/message/${enc(id)}/flags`, {
      method: 'POST', body: JSON.stringify({ folder, add, remove })
    }),
  addFolder: (name: string, parentId?: string) => api<QueuedResult>('/folder', {
    method: 'POST', body: JSON.stringify({ name, parentId })
  }),
  deleteFolder: (name: string) => api<QueuedResult>(`/folder?path=${encodeURIComponent(name)}`, { method: 'DELETE' }),
  renameFolder: (from: string, name: string): Promise<{ success: boolean, path: string, queued?: boolean }> => api('/folder/rename', {
    method: 'POST', body: JSON.stringify({ from, name })
  }),
  attachment: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${attachmentPath(id, attachmentId, folder)}`),
  decryptedAttachment: (id: string, attachmentId: string, folder: string, part?: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { part })}`),
  decryptedAttachmentInfo: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { info: true })}`),
  scheduled: () => api<{ messages?: ScheduledListItem[] }>('/scheduled'),
  scheduledMessage: (id: string, account?: string) => api<ScheduledFull>(`/scheduled/${encodeURIComponent(id)}`, asAccount(account)),
  cancelScheduled: (id: string, account?: string, shown?: string) => api<{ success?: boolean }>(`/scheduled/${encodeURIComponent(id)}${shown ? `?status=${encodeURIComponent(shown)}` : ''}`, { ...asAccount(account), method: 'DELETE' }),
  sendScheduledNow: (id: string, account?: string, resend = false): Promise<{ success: boolean, rejected?: string[] }> =>
    api(`/scheduled/${encodeURIComponent(id)}/send-now`, { ...asAccount(account), method: 'POST', ...(resend ? { body: JSON.stringify({ resend }) } : {}) }),
  dismissDelivery: (id: string) => api<{ success: boolean }>(`/deliveries/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  preferences: (): Promise<{ conversationView?: boolean, undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }> => api('/preferences'),
  setPreferences: (patch: { conversationView?: boolean, undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }): Promise<{ conversationView?: boolean, undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }> =>
    api('/preferences', { method: 'PUT', body: JSON.stringify(patch) }),
  checkGrammar: (text: string, lang: 'auto' | 'de' | 'en'): Promise<{ matches: { offset: number, length: number, message: string, replacements: string[], rule: string }[] }> =>
    api('/grammar/check', { method: 'POST', body: JSON.stringify({ text, lang }) }),
  version: (): Promise<{ running: string, installed: string }> => api('/version'),
  idle: () => {
    const base = withToken(`${API_BASE}/api/idle`)
    if (!activeAccountEmail) return base
    return `${base}${base.includes('?') ? '&' : '?'}account=${encodeURIComponent(activeAccountEmail)}`
  },
}

export const RulesAPI = {
  get: () => api<{ rules: unknown[] }>('/rules'),
  save: (rules: unknown[]) => api<{ success?: boolean }>('/rules', { method: 'PUT', body: JSON.stringify({ rules }) }),
}

export interface NewMailSettings { enabled: boolean, folders: Record<string, string[]> }

export const NewMailAPI = {
  settings: () => api<NewMailSettings>('/new-mail/settings'),
  save: (next: NewMailSettings) => api<NewMailSettings>('/new-mail/settings', { method: 'PUT', body: JSON.stringify(next) }),
  check: () => api<{ ok: boolean }>('/new-mail/check', { method: 'POST' }),
  foldersOf: (email: string) => api<{ folders?: Folder[] }>('/folders', { headers: accountHeaders(email) }),
  stream: () => withToken(`${API_BASE}/api/new-mail/stream`),
}

export const OfflineAPI = {
  events: (signal: AbortSignal) => apiFetch(`${API_BASE}/api/offline/events`, { signal }),
  sync: (email: string): Promise<{ started: boolean }> => api('/offline/sync', { method: 'POST', body: JSON.stringify({ email }) }),
  pause: (email: string, paused: boolean): Promise<{ paused: boolean }> => api('/offline/pause', { method: 'POST', body: JSON.stringify({ email, paused }) }),
  setScope: (email: string, scope: string, skip: string[]): Promise<{ scope: string, skip: string[] }> => api('/offline/scope', { method: 'POST', body: JSON.stringify({ email, scope, skip }) }),
  dismissFailed: (email: string): Promise<{ dismissed: number }> => api('/offline/dismiss-failed', { method: 'POST', body: JSON.stringify({ email }) }),
}

const asAccount = (email?: string): RequestInit => (email ? { headers: accountHeaders(email) } : {})

function toCal(e: CollectionEntry) { return { uri: e.href ?? e.uri ?? '', name: e.displayname ?? e.name ?? '' } }

export const CalendarAPI = {
  calendars: (email?: string, background = false) => api<RawCollections & { failed?: boolean }>(`/calendar/calendars${background ? '?background=1' : ''}`, asAccount(email)).then((r) => ({
    failed: r.failed === true,
    configured: r.configured !== false,
    calendars: (r.calendars || []).map(toCal),
    offline: r.offline === true
  })),
  events: (calendar: string, start: string, end: string, email?: string, background = false) =>
    api<{ events?: ApiEvent[], offline?: boolean, failed?: boolean }>(`/calendar/events?calendar=${encodeURIComponent(calendar)}&start=${start}&end=${end}${background ? '&background=1' : ''}`, asAccount(email)),
  saveEvent: (calendar: string, ics: string, uid?: string, href?: string, etag?: string, from?: string, moveSource?: { calendar: string, etag?: string }, draftRevision?: string) =>
    api<QueuedResult & { sourceQueued?: boolean }>('/calendar/event', { method: 'PUT', body: JSON.stringify({ calendar, ics, uid, href, etag, from, moveSource, draftRevision }) }),
  createEvent: (calendar: string, ics: string, uid: string, email?: string) =>
    api<QueuedResult>('/calendar/event', { ...asAccount(email), method: 'PUT', body: JSON.stringify({ calendar, ics, uid, create: true }) }),
  deleteEvent: (calendar: string, uid: string, href?: string, moved?: boolean, etag?: string, draftRevision?: string) =>
    api<QueuedResult>(`/calendar/event?calendar=${encodeURIComponent(calendar)}&uid=${encodeURIComponent(uid)}${href ? `&href=${encodeURIComponent(href)}` : ''}${moved ? '&moved=1' : ''}${etag !== undefined ? `&etag=${encodeURIComponent(etag)}` : ''}`, { method: 'DELETE', body: draftRevision ? JSON.stringify({ draftRevision }) : undefined }),
  importICS: (calendar: string, ics: string): Promise<{ imported: number, total: number, failed?: { uid: string, error: string }[] }> =>
    api('/calendar/import', { method: 'POST', body: JSON.stringify({ calendar, ics }) }),
  exportICS: (calendar: string) => apiFetch(`${API_BASE}/api/calendar/export?calendar=${encodeURIComponent(calendar)}`),
}

export interface ApiTask {
  uid: string
  href: string
  etag: string
  ics: string
  summary: string
  notes: string
  due: string
  start: string
  done: boolean
  completed: string
  created: string
  parent: string
  rrule: string
  next?: string | null
  nextCount?: number
  alarms: EventAlarm[]
}

export interface TaskListEntry { href: string, name: string }

export const TasksAPI = {
  lists: (email?: string, background = false) =>
    api<{ configured?: boolean, lists?: TaskListEntry[], offline?: boolean, failed?: boolean }>(`/tasks/lists${background ? '?background=1' : ''}`, asAccount(email)),
  createList: (name: string, email?: string) =>
    api<{ success: boolean, list: TaskListEntry }>('/tasks/lists', { ...asAccount(email), method: 'POST', body: JSON.stringify({ name }) }),
  tasks: (list: string, email?: string, background = false) =>
    api<{ tasks?: ApiTask[], skipped?: number, offline?: boolean, failed?: boolean }>(`/tasks?list=${encodeURIComponent(list)}${background ? '&background=1' : ''}`, asAccount(email)),
  save: (item: { list: string, ics: string, uid: string, href?: string, etag?: string, create?: boolean }, email?: string) =>
    api<QueuedResult>('/tasks/item', { ...asAccount(email), method: 'PUT', body: JSON.stringify(item) }),
  remove: (list: string, task: { uid: string, href: string, etag: string }, email?: string, parent?: string) =>
    api<QueuedResult>(`/tasks/item?list=${encodeURIComponent(list)}&uid=${encodeURIComponent(task.uid)}&href=${encodeURIComponent(task.href)}&etag=${encodeURIComponent(task.etag)}${parent ? `&parent=${encodeURIComponent(parent)}` : ''}`, { ...asAccount(email), method: 'DELETE' }),
}

export interface CalSubscription { id: string, name: string, host: string }

const subscriptionPath = (id: string) => `/calendar/subscriptions/${encodeURIComponent(id)}`

export const SubscriptionAPI = {
  list: (): Promise<CalSubscription[]> => api<{ subscriptions?: CalSubscription[] }>('/calendar/subscriptions').then((r) => r.subscriptions || []),
  add: (url: string, name: string): Promise<{ subscription: CalSubscription }> => api('/calendar/subscriptions', { method: 'POST', body: JSON.stringify({ url, name }) }),
  rename: (id: string, name: string): Promise<{ subscription: CalSubscription }> => api(subscriptionPath(id), { method: 'PATCH', body: JSON.stringify({ name }) }),
  remove: (id: string): Promise<{ success: boolean }> => api(subscriptionPath(id), { method: 'DELETE' }),
  events: (id: string, start: string, end: string): Promise<{ events?: ApiEvent[], warning?: string }> => api(`${subscriptionPath(id)}/events?start=${start}&end=${end}`),
}

export interface InvitationState { offline?: boolean, unverified?: boolean, invitation: Invitation, stored: StoredCopy | null, calendar: boolean }
export interface InvitationResult { success: boolean, stored: StoredCopy | null, sent?: boolean, calendarError?: string }

const invitationPath = (id: string, folder: string, calendar: string, action = '', confirmed = false) =>
  `/message/${encodeURIComponent(id)}/invitation${action}?folder=${encodeURIComponent(folder)}${calendar ? `&calendar=${encodeURIComponent(calendar)}` : ''}${confirmed ? '&confirm=1' : ''}`

export const InvitationAPI = {
  get: (id: string, folder: string, calendar: string): Promise<InvitationState> => api(invitationPath(id, folder, calendar)),
  add: (id: string, folder: string, calendar: string, confirmed = false, preview?: string): Promise<InvitationResult> => api(invitationPath(id, folder, calendar, '/add', confirmed), { method: 'POST', body: JSON.stringify({ preview }) }),
  remove: (id: string, folder: string, calendar: string, confirmed = false, preview?: string): Promise<InvitationResult> => api(invitationPath(id, folder, calendar, '/remove', confirmed), { method: 'POST', body: JSON.stringify({ preview }) }),
  reply: (id: string, folder: string, calendar: string, partstat: Partstat, confirmed: boolean, request: { sendId: string, resend?: boolean, preview?: string, attemptedAt?: string }): Promise<InvitationResult> =>
    api(invitationPath(id, folder, calendar, '/reply', confirmed), { method: 'POST', body: JSON.stringify({ partstat, ...request }) }),
}

export interface CollectionDefaults { calendar: string, addressBook: string }

export const DefaultsAPI = {
  get: (email?: string): Promise<CollectionDefaults> => api('/defaults', asAccount(email)),
  set: (patch: Partial<CollectionDefaults>, email?: string): Promise<CollectionDefaults> =>
    api('/defaults', { ...asAccount(email), method: 'PUT', body: JSON.stringify(patch) }),
}

export const GoaAPI = {
  accounts: async (): Promise<{ available: boolean, accounts: GoaAccount[] }> => {
    const res = await apiFetch(`${API_BASE}/api/goa/accounts`)
    return res.json()
  },
  import: (goaId: string, opts: { importMail?: boolean, importDav?: boolean, targetEmail?: string } = {}): Promise<{ success: boolean, id: string, email?: string }> =>
    api('/goa/import', { method: 'POST', body: JSON.stringify({ goaId, ...opts }) }),
}

export const ContactsAPI = {
  addressBooks: (email?: string) => api<RawCollections>('/contacts/calendars', asAccount(email)).then((r) => ({
    configured: r.configured !== false,
    addressBooks: contactsFirst<{ uri: string, name: string }>((r.addressBooks || r.calendars || []).map(toCal)),
    offline: r.offline === true
  })),
  contacts: (book: string, q?: string, fresh = false) =>
    api<{ contacts?: ApiContact[], offline?: boolean }>(`/contacts?book=${encodeURIComponent(book)}${q ? `&q=${encodeURIComponent(q)}` : ''}${fresh ? '&fresh=1' : ''}`),
  saveContact: (book: string, vcf: string, href?: string) =>
    api<QueuedResult>('/contact', { method: 'PUT', body: JSON.stringify({ book, vcf, href }) }),
  deleteContact: (book: string, uid: string, href?: string) =>
    api<QueuedResult>(`/contact?book=${encodeURIComponent(book)}&uid=${encodeURIComponent(uid)}${href ? `&href=${encodeURIComponent(href)}` : ''}`, { method: 'DELETE' }),
  importVCF: (book: string, vcf: string): Promise<{ imported: number, total: number, failed?: { uid: string, error: string }[] }> =>
    api('/contacts/import', { method: 'POST', body: JSON.stringify({ book, vcf }) }),
  exportVCF: (book: string) => apiFetch(`${API_BASE}/api/contacts/export?book=${encodeURIComponent(book)}`),
}
