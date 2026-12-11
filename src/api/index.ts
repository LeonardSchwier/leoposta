import { attachmentPath, decryptedAttachmentPath } from '../lib/attachmentDownload'
import { accountHeaders } from '../lib/accountHeader'
import type { Invitation, StoredCopy, Partstat } from '../lib/invitation'
import { contactsFirst } from '../lib/addressBooks'

const API_BASE = import.meta.env.VITE_API_URL || ''
const API_TOKEN: string =
  (globalThis as { __LEOPOSTA_DESKTOP_TOKEN__?: string }).__LEOPOSTA_DESKTOP_TOKEN__ ||
  import.meta.env.VITE_LEOPOSTA_TOKEN ||
  ''
const withToken = (url: string) => (API_TOKEN ? `${url}?token=${encodeURIComponent(API_TOKEN)}` : url)

let activeAccountEmail: string | null = null
export function setActiveAccountEmail(email: string | null) {
  activeAccountEmail = email
}
export function getActiveAccountEmail(): string | null {
  return activeAccountEmail
}

function authHeaders(extra: HeadersInit = {}): Record<string, string> {
  const h = new Headers({ 'Content-Type': 'application/json', 'x-leoposta-token': API_TOKEN })
  for (const [key, value] of Object.entries(accountHeaders(activeAccountEmail))) h.set(key, value)
  new Headers(extra).forEach((value, key) => h.set(key, value))
  return Object.fromEntries(h)
}

export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, headers: authHeaders(init.headers) })
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiError'
  }
}

async function api(path: string, options: RequestInit = {}): Promise<any> {
  const res = await fetch(`${API_BASE}/api${path}`, {
    ...options,
    headers: authHeaders(options.headers)
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new ApiError(err.error || `API error ${res.status}`, res.status)
  }
  return res.json()
}

export const AccountAPI = {
  list: () => api('/accounts'),
  add: (data: any) => api('/accounts', { method: 'POST', body: JSON.stringify(data) }),
  update: (email: string, data: any) =>
    api(`/accounts/${encodeURIComponent(email)}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (email: string) =>
    api(`/accounts/${encodeURIComponent(email)}`, { method: 'DELETE' }),
  getActive: (): Promise<{ email: string | null }> => api('/active-account'),
  setActive: (email: string) => api('/active-account', { method: 'PUT', body: JSON.stringify({ email }) }),
}

const enc = encodeURIComponent

export const MailAPI = {
  status: () => api('/status'),
  account: () => api('/account'),
  messages: (folder: string, limit = 50, offset = 0) =>
    api(`/messages?folder=${enc(folder)}&limit=${limit}${offset ? `&offset=${offset}` : ''}`),
  message: (id: string, folder: string) => api(`/message/${enc(id)}?folder=${enc(folder)}`),
  folders: () => api('/folders'),
  offlineSync: (): Promise<{ started: boolean }> => api('/offline/sync', { method: 'POST', body: '{}' }),
  search: (query: string, folder = 'INBOX') => api(`/search?q=${enc(query)}&folder=${enc(folder)}`),
  send: (data: any) => api('/send', { method: 'POST', body: JSON.stringify(data) }),
  saveDraft: (data: any): Promise<{ success: boolean, folder: string, uid?: number, replaced?: boolean }> =>
    api('/drafts', { method: 'POST', body: JSON.stringify(data) }),
  discardDraft: (uid: string): Promise<{ success: boolean, discarded: boolean }> =>
    api(`/drafts/${enc(uid)}`, { method: 'DELETE' }),
  delete: (id: string, folder: string): Promise<{ success: boolean, trashed: boolean, folder: string, uid?: number }> =>
    api(`/message/${enc(id)}?folder=${enc(folder)}`, { method: 'DELETE' }),
  move: (id: string, from: string, to: string): Promise<{ success: boolean, folder: string, uid?: number }> => api(`/message/${enc(id)}/move`, {
    method: 'POST', body: JSON.stringify({ from, to })
  }),
  moveToSpecial: (id: string, from: string, specialUse: '\\Archive' | '\\Junk' | '\\Trash' | '\\Inbox'): Promise<{ success: boolean, folder: string, uid?: number }> =>
    api(`/message/${enc(id)}/move`, { method: 'POST', body: JSON.stringify({ from, toSpecialUse: specialUse }) }),
  rawHeaders: (id: string, folder: string): Promise<{ headers: string, truncated: boolean }> =>
    api(`/message/${enc(id)}/headers?folder=${enc(folder)}`),
  setFlags: (id: string, folder: string, add: string[], remove: string[]) =>
    api(`/message/${enc(id)}/flags`, {
      method: 'POST', body: JSON.stringify({ folder, add, remove })
    }),
  addFolder: (name: string, parentId?: string) => api('/folder', {
    method: 'POST', body: JSON.stringify({ name, parentId })
  }),
  deleteFolder: (name: string) => api(`/folder?path=${encodeURIComponent(name)}`, { method: 'DELETE' }),
  renameFolder: (from: string, name: string): Promise<{ success: boolean, path: string }> => api('/folder/rename', {
    method: 'POST', body: JSON.stringify({ from, name })
  }),
  attachment: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${attachmentPath(id, attachmentId, folder)}`),
  decryptedAttachment: (id: string, attachmentId: string, folder: string, part?: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { part })}`),
  decryptedAttachmentInfo: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { info: true })}`),
  scheduled: () => api('/scheduled'),
  scheduledMessage: (id: string) => api(`/scheduled/${encodeURIComponent(id)}`),
  cancelScheduled: (id: string) => api(`/scheduled/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  sendScheduledNow: (id: string): Promise<{ success: boolean, rejected?: string[] }> =>
    api(`/scheduled/${encodeURIComponent(id)}/send-now`, { method: 'POST' }),
  preferences: (): Promise<{ undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }> => api('/preferences'),
  setPreferences: (patch: { undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }): Promise<{ undoSendSeconds?: number, trackingProtection?: boolean, linkProtection?: boolean, authWarnings?: boolean, safeView?: boolean, downloadAsk?: boolean, downloadDir?: string, dateLocale?: string, spellcheck?: boolean, spellLang?: 'auto' | 'de' | 'en', grammarCheck?: boolean, grammarPort?: number }> =>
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

export const OfflineAPI = {
  events: (signal: AbortSignal) => apiFetch(`${API_BASE}/api/offline/events`, { signal }),
  sync: (email: string): Promise<{ started: boolean }> => api('/offline/sync', { method: 'POST', body: JSON.stringify({ email }) }),
  dismissFailed: (email: string): Promise<{ dismissed: number }> => api('/offline/dismiss-failed', { method: 'POST', body: JSON.stringify({ email }) }),
}

const asAccount = (email?: string): RequestInit => (email ? { headers: accountHeaders(email) } : {})

function toCal(e: any) { return { uri: e.href ?? e.uri, name: e.displayname ?? e.name ?? '' } }

export const CalendarAPI = {
  calendars: (email?: string) => api('/calendar/calendars', asAccount(email)).then((r: any) => ({
    configured: r.configured !== false,
    calendars: (r.calendars || []).map(toCal),
    offline: r.offline === true
  })),
  events: (calendar: string, start: string, end: string) =>
    api(`/calendar/events?calendar=${encodeURIComponent(calendar)}&start=${start}&end=${end}`),
  saveEvent: (calendar: string, ics: string, uid?: string, href?: string) =>
    api('/calendar/event', { method: 'PUT', body: JSON.stringify({ calendar, ics, uid, href }) }),
  deleteEvent: (calendar: string, uid: string, href?: string) =>
    api(`/calendar/event?calendar=${encodeURIComponent(calendar)}&uid=${encodeURIComponent(uid)}${href ? `&href=${encodeURIComponent(href)}` : ''}`, { method: 'DELETE' }),
  importICS: (calendar: string, ics: string): Promise<{ imported: number, total: number, failed?: { uid: string, error: string }[] }> =>
    api('/calendar/import', { method: 'POST', body: JSON.stringify({ calendar, ics }) }),
}

export interface InvitationState { invitation: Invitation, stored: StoredCopy | null, calendar: boolean }
export interface InvitationResult { success: boolean, stored: StoredCopy | null, sent?: boolean, calendarError?: string }

const invitationPath = (id: string, folder: string, calendar: string, action = '') =>
  `/message/${encodeURIComponent(id)}/invitation${action}?folder=${encodeURIComponent(folder)}${calendar ? `&calendar=${encodeURIComponent(calendar)}` : ''}`

export const InvitationAPI = {
  get: (id: string, folder: string, calendar: string): Promise<InvitationState> => api(invitationPath(id, folder, calendar)),
  add: (id: string, folder: string, calendar: string): Promise<InvitationResult> => api(invitationPath(id, folder, calendar, '/add'), { method: 'POST' }),
  remove: (id: string, folder: string, calendar: string): Promise<InvitationResult> => api(invitationPath(id, folder, calendar, '/remove'), { method: 'POST' }),
  reply: (id: string, folder: string, calendar: string, partstat: Partstat): Promise<InvitationResult> =>
    api(invitationPath(id, folder, calendar, '/reply'), { method: 'POST', body: JSON.stringify({ partstat }) }),
}

export interface CollectionDefaults { calendar: string, addressBook: string }

export const DefaultsAPI = {
  get: (email?: string): Promise<CollectionDefaults> => api('/defaults', asAccount(email)),
  set: (patch: Partial<CollectionDefaults>, email?: string): Promise<CollectionDefaults> =>
    api('/defaults', { ...asAccount(email), method: 'PUT', body: JSON.stringify(patch) }),
}

export const GoaAPI = {
  accounts: async (): Promise<{ available: boolean, accounts: any[] }> => {
    const res = await apiFetch(`${API_BASE}/api/goa/accounts`)
    return res.json()
  },
  import: (goaId: string, opts: { importMail?: boolean, importDav?: boolean, targetEmail?: string } = {}): Promise<{ success: boolean, id: string, email?: string }> =>
    api('/goa/import', { method: 'POST', body: JSON.stringify({ goaId, ...opts }) }),
}

export const ContactsAPI = {
  addressBooks: (email?: string) => api('/contacts/calendars', asAccount(email)).then((r: any) => ({
    configured: r.configured !== false,
    addressBooks: contactsFirst<{ uri: string, name: string }>((r.addressBooks || r.calendars || []).map(toCal)),
    offline: r.offline === true
  })),
  contacts: (book: string, q?: string) =>
    api(`/contacts?book=${encodeURIComponent(book)}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
  saveContact: (book: string, vcf: string, href?: string) =>
    api('/contact', { method: 'PUT', body: JSON.stringify({ book, vcf, href }) }),
  deleteContact: (book: string, uid: string, href?: string) =>
    api(`/contact?book=${encodeURIComponent(book)}&uid=${encodeURIComponent(uid)}${href ? `&href=${encodeURIComponent(href)}` : ''}`, { method: 'DELETE' }),
  importVCF: (book: string, vcf: string): Promise<{ imported: number, total: number, failed?: { uid: string, error: string }[] }> =>
    api('/contacts/import', { method: 'POST', body: JSON.stringify({ book, vcf }) }),
}
