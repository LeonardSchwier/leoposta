import { attachmentPath, decryptedAttachmentPath } from '../lib/attachmentDownload'
import { accountHeaders } from '../lib/accountHeader'

const API_BASE = import.meta.env.VITE_API_URL || ''
// The desktop shell generates a fresh token per launch and injects it before
// any page script runs; the browser/PWA build uses the build-time token.
const API_TOKEN: string =
  (globalThis as { __LEOPOSTA_DESKTOP_TOKEN__?: string }).__LEOPOSTA_DESKTOP_TOKEN__ ||
  import.meta.env.VITE_LEOPOSTA_TOKEN ||
  ''
const withToken = (url: string) => (API_TOKEN ? `${url}?token=${encodeURIComponent(API_TOKEN)}` : url)

/** Active account email; when set, every request is scoped to it via the account header (lib/accountHeader.ts). */
let activeAccountEmail: string | null = null
export function setActiveAccountEmail(email: string | null) {
  activeAccountEmail = email
}
export function getActiveAccountEmail(): string | null {
  return activeAccountEmail
}

function authHeaders(extra: HeadersInit = {}): Record<string, string> {
  // Merge through Headers.set: header names are case-insensitive, and a plain
  // object spread kept 'Content-Type' next to the caller's 'content-type', so
  // fetch sent "application/json, application/json" and express.json() left
  // req.body undefined.
  const h = new Headers({ 'Content-Type': 'application/json', 'x-leoposta-token': API_TOKEN })
  for (const [key, value] of Object.entries(accountHeaders(activeAccountEmail))) h.set(key, value)
  new Headers(extra).forEach((value, key) => h.set(key, value))
  return Object.fromEntries(h)
}

/** fetch() with the API token + account headers; use for raw stream calls. */
export function apiFetch(input: string, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, headers: authHeaders(init.headers) })
}

/** A failed API call; `status` is the HTTP status (404: the message is gone). */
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
  /** The account last chosen in the UI (lib/activeAccountMemory.ts). */
  getActive: (): Promise<{ email: string | null }> => api('/active-account'),
  setActive: (email: string) => api('/active-account', { method: 'PUT', body: JSON.stringify({ email }) }),
}

const enc = encodeURIComponent

export const MailAPI = {
  status: () => api('/status'),
  account: () => api('/account'),
  // Mailbox paths are free text ("# Archive", "R&D"): always encode them, or a
  // "#" turns the rest of the URL into a fragment and the server sees folder="".
  /** One page, newest first: the `limit` messages after the newest `offset`. */
  messages: (folder: string, limit = 50, offset = 0) =>
    api(`/messages?folder=${enc(folder)}&limit=${limit}${offset ? `&offset=${offset}` : ''}`),
  message: (id: string, folder: string) => api(`/message/${enc(id)}?folder=${enc(folder)}`),
  folders: () => api('/folders'),
  search: (query: string, folder = 'INBOX') => api(`/search?q=${enc(query)}&folder=${enc(folder)}`),
  send: (data: any) => api('/send', { method: 'POST', body: JSON.stringify(data) }),
  /** Store the compose window as a draft in the account's Drafts mailbox.
   *  Resolves { success, folder, uid? }: `folder` is the real IMAP path. With
   *  `replaceUid` (a reopened draft) the server removes that old draft once the
   *  new one is stored. */
  saveDraft: (data: any): Promise<{ success: boolean, folder: string, uid?: number, replaced?: boolean }> =>
    api('/drafts', { method: 'POST', body: JSON.stringify(data) }),
  /** Remove a draft from the Drafts mailbox for good (it has been sent). */
  discardDraft: (uid: string): Promise<{ success: boolean, discarded: boolean }> =>
    api(`/drafts/${enc(uid)}`, { method: 'DELETE' }),
  /** Move to Trash (or, inside Trash, delete for good). Resolves { trashed, folder }. */
  delete: (id: string, folder: string): Promise<{ success: boolean, trashed: boolean, folder: string }> =>
    api(`/message/${enc(id)}?folder=${enc(folder)}`, { method: 'DELETE' }),
  move: (id: string, from: string, to: string): Promise<{ success: boolean, folder: string }> => api(`/message/${enc(id)}/move`, {
    method: 'POST', body: JSON.stringify({ from, to })
  }),
  /** Move to the server's special-use mailbox (RFC 6154), whatever it is called. */
  moveToSpecial: (id: string, from: string, specialUse: '\\Archive' | '\\Junk' | '\\Trash' | '\\Inbox'): Promise<{ success: boolean, folder: string }> =>
    api(`/message/${enc(id)}/move`, { method: 'POST', body: JSON.stringify({ from, toSpecialUse: specialUse }) }),
  setFlags: (id: string, folder: string, add: string[], remove: string[]) =>
    api(`/message/${enc(id)}/flags`, {
      method: 'POST', body: JSON.stringify({ folder, add, remove })
    }),
  addFolder: (name: string, parentId?: string) => api('/folder', {
    method: 'POST', body: JSON.stringify({ name, parentId })
  }),
  deleteFolder: (name: string) => api(`/folder?path=${encodeURIComponent(name)}`, { method: 'DELETE' }),
  /** Rename a folder in place (same parent); resolves { success, path } with its new path. */
  renameFolder: (from: string, name: string): Promise<{ success: boolean, path: string }> => api('/folder/rename', {
    method: 'POST', body: JSON.stringify({ from, name })
  }),
  /** Authenticated download of one received attachment (see lib/attachmentDownload). */
  attachment: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${attachmentPath(id, attachmentId, folder)}`),
  /** An encrypted attachment, decrypted by the server with the account's key
   * (see lib/encryptedAttachment). */
  decryptedAttachment: (id: string, attachmentId: string, folder: string, part?: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { part })}`),
  /** Name, type, signature and inner attachments of a decrypted attachment. */
  decryptedAttachmentInfo: (id: string, attachmentId: string, folder: string) =>
    apiFetch(`${API_BASE}${decryptedAttachmentPath(id, attachmentId, folder, { info: true })}`),
  scheduled: () => api('/scheduled'),
  /** One scheduled mail whole (body and attachments), to edit it. */
  scheduledMessage: (id: string) => api(`/scheduled/${encodeURIComponent(id)}`),
  cancelScheduled: (id: string) => api(`/scheduled/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  idle: () => {
    const base = withToken(`${API_BASE}/api/idle`)
    if (!activeAccountEmail) return base
    // Without a token the URL has no query string yet.
    return `${base}${base.includes('?') ? '&' : '?'}account=${encodeURIComponent(activeAccountEmail)}`
  },
}

/** Map a DAV server entry ({href, displayname, etag}) to the UI shape ({uri, name}). */
function toCal(e: any) { return { uri: e.href ?? e.uri, name: e.displayname ?? e.name ?? '' } }

export const CalendarAPI = {
  /** `configured: false` when the account has no CalDAV URL (not an error). */
  calendars: () => api('/calendar/calendars').then((r: any) => ({
    configured: r.configured !== false,
    calendars: (r.calendars || []).map(toCal)
  })),
  events: (calendar: string, start: string, end: string) =>
    api(`/calendar/events?calendar=${encodeURIComponent(calendar)}&start=${start}&end=${end}`),
  /** `href`: the event's resource as listed by the server (edit in place). */
  saveEvent: (calendar: string, ics: string, uid?: string, href?: string) =>
    api('/calendar/event', { method: 'PUT', body: JSON.stringify({ calendar, ics, uid, href }) }),
  deleteEvent: (calendar: string, uid: string, href?: string) =>
    api(`/calendar/event?calendar=${encodeURIComponent(calendar)}&uid=${encodeURIComponent(uid)}${href ? `&href=${encodeURIComponent(href)}` : ''}`, { method: 'DELETE' }),
  importICS: (calendar: string, ics: string): Promise<{ imported: number, total: number, failed?: { uid: string, error: string }[] }> =>
    api('/calendar/import', { method: 'POST', body: JSON.stringify({ calendar, ics }) }),
}

export const GoaAPI = {
  /** Always 200: "not available on this platform/build" is a normal
   *  `{available: false, accounts: []}` body, not an error toast. */
  accounts: async (): Promise<{ available: boolean, accounts: any[] }> => {
    const res = await apiFetch(`${API_BASE}/api/goa/accounts`)
    return res.json()
  },
  import: (goaId: string, opts: { importMail?: boolean, importDav?: boolean, targetEmail?: string } = {}): Promise<{ success: boolean, id: string, email?: string }> =>
    api('/goa/import', { method: 'POST', body: JSON.stringify({ goaId, ...opts }) }),
}

export const ContactsAPI = {
  /** `configured: false` when the account has no CardDAV URL (not an error). */
  addressBooks: () => api('/contacts/calendars').then((r: any) => ({
    configured: r.configured !== false,
    addressBooks: (r.addressBooks || r.calendars || []).map(toCal)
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
