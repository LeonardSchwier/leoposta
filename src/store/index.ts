import { writable } from 'svelte/store'
import { get } from 'svelte/store'
import { setActiveAccountEmail } from '../api'
import { loadPersistedRefreshMode, saveRefreshMode } from '../refresh'
import type { Signature } from '../lib/signature'
import type { RefreshMode } from '../refresh'
import type { OutboundAttachment } from '../lib/attachments'

export interface MailMessage {
  id: string
  threadId?: string
  from: string
  /** Bare sender address; server sends this alongside the display-name `from`. */
  fromAddress?: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  bodyHtml?: string
  /** List preview text (server: lib/snippet.js); the full body comes on open. */
  snippet?: string
  hasAttachment?: boolean
  /** Set once the full message has been fetched (lib/openMessage.ts). */
  bodyLoaded?: boolean
  /** Why the full message could not be shown (deleted on the server, ...). */
  loadError?: string
  pgp?: {
    encrypted?: boolean
    decrypted?: boolean
    signed?: boolean
    verified?: boolean
    signer?: string
    error?: string
    isKey?: boolean
    armored?: string
    /** Undecryptable: the key IDs the message is encrypted to. */
    keyIds?: string[]
    /** pgp_gnupg_available: the GnuPG key that can open it. */
    gnupgKey?: string
    /** 'gnupg' when GnuPG on this computer decrypted it. */
    via?: string
  }
  date: string
  flags: string[]
  attachments?: Attachment[]
  folder: string
  headers: Record<string, string>
  /** Message-ID and References of the opened message (for reply threading). */
  messageId?: string
  references?: string[]
  /** Reply-To addresses ("Name <addr>"), when the message has that header. */
  replyTo?: string[]
}

export interface Attachment {
  /** Download id. Absent in the message list (it only has IMAP body-structure
   * parts) and for attachments of a PGP-decrypted message; present once the
   * message has been opened. */
  id?: string
  filename: string
  contentType: string
  size: number
  contentId?: string
  /** An image embedded in the HTML body; shown there, not as a download. */
  inline?: boolean
  /** The file is an OpenPGP encrypted message (.asc/.gpg/.pgp); opening it
   * decrypts it with the account's key. */
  encrypted?: boolean
}

export interface MailAccount {
  id: string
  name: string
  email: string
  imapHost: string
  imapPort: number
  imapTls: boolean
  imapUser: string
  imapPass: string
  smtpHost: string
  smtpPort: number
  smtpTls: boolean
  smtpUser: string
  smtpPass: string
  signature: Signature
  davUrl?: string
  davUser?: string
  davPass?: string
}

export interface Folder {
  id: string
  name: string
  parentId?: string | null
  specialUse?: string
  delimiter?: string | null
  noselect?: boolean
  /** Unread / total messages, from the server's STATUS (absent when unknown). */
  unseen?: number
  exists?: number
}

/** A draft reopened from the Drafts mailbox: saving or sending it replaces /
 * removes that server copy. */
/** What Compose was opened from, beyond the fields in the store. */
export interface ComposeDraft {
  /** A draft reopened from the Drafts mailbox (replaced on save, removed on send). */
  uid?: string
  attachments: OutboundAttachment[]
  /** An outbox message reopened for editing: removed once Compose sent, queued or saved it. */
  outboxId?: number
  /** The account that outbox message was written under: Compose sends from it. */
  account?: string
  /** A failed scheduled mail reopened for editing: deleted on the server likewise. */
  scheduledId?: string
}

export interface State {
  accounts: MailAccount[]
  activeAccountId: string | null
  folders: Folder[]
  activeFolder: string
  searchQuery: string
  messages: MailMessage[]
  selectedMessageId: string | null
  selectedIds: string[]
  selectionAnchorId: string | null
  unreadCount: number
  isComposing: boolean
  composeTo: string[]
  composeCc: string[]
  composeBcc: string[]
  composeSubject: string
  composeBody: string
  composeAttachments: Attachment[]
  composeScheduled: string | null
  composeReplyTo: string | null
  composeForward: boolean
  composeOriginalMessage: MailMessage | null
  composeDraft: ComposeDraft | null
  isLoading: boolean
  error: string | null
  refreshInterval: RefreshMode
}

const initialState: State = {
  accounts: [],
  activeAccountId: null,
  folders: [],
  activeFolder: 'INBOX',
  searchQuery: '',
  messages: [],
  selectedMessageId: null,
  selectedIds: [],
  selectionAnchorId: null,
  unreadCount: 0,
  isComposing: false,
  composeTo: [],
  composeCc: [],
  composeBcc: [],
  composeSubject: '',
  composeBody: '',
  composeAttachments: [],
  composeScheduled: null,
  composeReplyTo: null,
  composeForward: false,
  composeOriginalMessage: null,
  composeDraft: null,
  isLoading: false,
  error: null,
  refreshInterval: 'instant',
}

export const store = writable<State>(initialState)

// Actions (use setState for updates)
function syncActiveHeader() {
  const s = get(store)
  const active = s.accounts.find(a => a.id === s.activeAccountId) ?? null
  setActiveAccountEmail(active?.email ?? null)
}

export function setActiveAccount(id: string | null) {
  store.update(s => ({ ...s, activeAccountId: id }))
  syncActiveHeader()
}
export function addAccount(account: MailAccount) {
  store.update(s => ({ ...s, accounts: [...s.accounts, account], activeAccountId: account.id }))
  syncActiveHeader()
}
/** Replace the account list. The active account stays if it is still in the
 * list; otherwise `preferredId` (the remembered one, lib/activeAccountMemory)
 * if it is, else the first account. */
export function setAccounts(accounts: MailAccount[], preferredId: string | null = null) {
  const has = (id: string | null) => !!id && accounts.some(a => a.id === id)
  store.update(s => ({
    ...s,
    accounts,
    activeAccountId: has(s.activeAccountId)
      ? s.activeAccountId
      : has(preferredId) ? preferredId : (accounts[0]?.id ?? null)
  }))
  syncActiveHeader()
}
export function updateAccount(account: MailAccount) {
  store.update(s => ({
    ...s,
    accounts: s.accounts.map(a => (a.id === account.id ? account : a))
  }))
  syncActiveHeader()
}
export function removeAccount(id: string) {
  store.update(s => ({
    ...s,
    accounts: s.accounts.filter(a => a.id !== id),
    activeAccountId: s.activeAccountId === id ? null : s.activeAccountId
  }))
  syncActiveHeader()
}

/** Convenience selector for the currently-active account object. */
export function getActiveAccount(): MailAccount | null {
  const s = get(store)
  return s.accounts.find(a => a.id === s.activeAccountId) ?? null
}
export function setFolders(folders: Folder[]) {
  store.update(s => ({ ...s, folders }))
}
/** Change a folder's unread count right away (e.g. a message was just read);
 * the next folder list from the server replaces it with the real number. */
export function adjustUnseen(folderId: string, delta: number) {
  store.update(s => ({
    ...s,
    folders: s.folders.map(f => (f.id === folderId && typeof f.unseen === 'number'
      ? { ...f, unseen: Math.max(0, f.unseen + delta) }
      : f))
  }))
}
export function setActiveFolder(folder: string) {
  store.update(s => ({ ...s, activeFolder: folder, messages: [], selectedMessageId: null, selectedIds: [], selectionAnchorId: null }))
}
export function selectMessage(id: string | null) {
  store.update(s => ({ ...s, selectedMessageId: id, selectedIds: id ? [id] : [], selectionAnchorId: id }))
}
// Shift+Arrow: move the active message to `id` and select the whole range
// between the anchor (where the selection started) and `id`.
export function extendSelectionTo(id: string) {
  store.update(s => {
    const anchor = s.selectionAnchorId ?? s.selectedMessageId
    const ids = s.messages.map(m => m.id)
    const a = anchor ? ids.indexOf(anchor) : -1
    const b = ids.indexOf(id)
    if (a === -1 || b === -1) {
      return { ...s, selectedMessageId: id, selectedIds: [id], selectionAnchorId: anchor ?? id }
    }
    const [lo, hi] = a <= b ? [a, b] : [b, a]
    return { ...s, selectedMessageId: id, selectedIds: ids.slice(lo, hi + 1) }
  })
}
export function setMessages(messages: MailMessage[]) {
  store.update(s => ({ ...s, messages }))
}
export function addMessage(message: MailMessage) {
  store.update(s => ({ ...s, messages: [message, ...s.messages] }))
}
export function updateMessage(id: string, updates: Partial<MailMessage>) {
  store.update(s => ({
    ...s,
    messages: s.messages.map(m => m.id === id ? { ...m, ...updates } : m)
  }))
}
/** Remove messages from the list. When the open message is among them, the
 * one that takes its place opens (delete/archive walk the list), unless
 * `selectNext` is false: a message that turned out to be gone on the server
 * must not open another one (opening marks it read). */
export function deleteMessages(ids: string[], { selectNext = true }: { selectNext?: boolean } = {}) {
  store.update(s => {
    const remove = new Set(ids)
    if (![...remove].some(id => s.messages.some(m => m.id === id))) return s
    const activeIdx = s.messages.findIndex(m => m.id === s.selectedMessageId)
    const messages = s.messages.filter(m => !remove.has(m.id))
    let selectedMessageId = s.selectedMessageId
    let selectedIds = s.selectedIds.filter(id => !remove.has(id))
    // If the active message was deleted, move the selection to the message
    // that takes its place (the next one; the new last one if it was last),
    // so keyboard delete/archive can walk through the whole list.
    if (selectedMessageId && remove.has(selectedMessageId)) {
      const next = selectNext ? (messages[activeIdx] ?? messages[messages.length - 1] ?? null) : null
      selectedMessageId = next ? next.id : null
      selectedIds = next ? [next.id] : []
    }
    return { ...s, messages, selectedMessageId, selectedIds }
  })
}
export function deleteMessage(id: string) {
  deleteMessages([id])
}
export function setComposing(composing: boolean) {
  store.update(s => ({ ...s, isComposing: composing }))
}
export function setComposeTo(to: string[]) {
  store.update(s => ({ ...s, composeTo: to }))
}
export function setComposeCc(cc: string[]) {
  store.update(s => ({ ...s, composeCc: cc }))
}
export function setComposeBcc(bcc: string[]) {
  store.update(s => ({ ...s, composeBcc: bcc }))
}
export function setComposeSubject(subject: string) {
  store.update(s => ({ ...s, composeSubject: subject }))
}
export function setComposeBody(body: string) {
  store.update(s => ({ ...s, composeBody: body }))
}
export function setComposeScheduled(date: string | null) {
  store.update(s => ({ ...s, composeScheduled: date }))
}
export function setComposeReplyTo(messageId: string | null) {
  store.update(s => ({ ...s, composeReplyTo: messageId }))
}
export function setComposeForward(forward: boolean) {
  store.update(s => ({ ...s, composeForward: forward }))
}

export function setRefreshInterval(mode: RefreshMode) {
  store.update(s => ({ ...s, refreshInterval: mode }))
  saveRefreshMode(mode)
}

export function bootstrapRefreshMode() {
  setRefreshInterval(loadPersistedRefreshMode())
}
export function setComposeOriginalMessage(message: MailMessage | null) {
  store.update(s => ({ ...s, composeOriginalMessage: message }))
}
export function setComposeDraft(draft: ComposeDraft | null) {
  store.update(s => ({ ...s, composeDraft: draft }))
}
/** Put a message back into the list at `index` (an action on it failed). */
export function restoreMessage(message: MailMessage, index: number) {
  store.update(s => {
    if (s.messages.some(m => m.id === message.id)) return s
    const messages = [...s.messages]
    messages.splice(Math.min(Math.max(0, index), messages.length), 0, message)
    return { ...s, messages }
  })
}
export function setUnreadCount(count: number) {
  store.update(s => ({ ...s, unreadCount: count }))
}
export function setIsLoading(loading: boolean) {
  store.update(s => ({ ...s, isLoading: loading }))
}
export function setError(error: string | null) {
  store.update(s => ({ ...s, error }))
}
export function clearCompose() {
  store.update(s => ({
    ...s,
    composeTo: [],
    composeCc: [],
    composeBcc: [],
    composeSubject: '',
    composeBody: '',
    composeAttachments: [],
    composeScheduled: null,
    composeReplyTo: null,
    composeForward: false,
    composeOriginalMessage: null,
    composeDraft: null
  }))
}
// Non-reactive getter for use in event handlers
export function getState(): State {
  return get(store)
}
