import type { UnsubscribeHeader } from '../lib/unsubscribe'
import type { AuthInfo } from '../lib/authCheck'
import type { Invitation } from '../lib/invitation'
import type { FoundEvent } from '../lib/mailEvents'
import { writable } from 'svelte/store'
import { ownerOf } from '../lib/mailRef'
import { get } from 'svelte/store'
import { setActiveAccountEmail } from '../api'
import { loadPersistedRefreshMode, saveRefreshMode } from '../refresh'
import type { Signature } from '../lib/signature'
import type { RefreshMode } from '../refresh'
import type { OutboundAttachment } from '../lib/attachments'

export interface MailMessage {
  offline?: boolean
  outside?: boolean
  id: string
  threadId?: string
  from: string
  fromAddress?: string
  to: string[]
  cc?: string[]
  bcc?: string[]
  subject: string
  body: string
  bodyHtml?: string
  snippet?: string
  hasAttachment?: boolean
  bodyLoaded?: boolean
  loadError?: string
  pgp?: {
    kind?: 'smime'
    encrypted?: boolean
    decrypted?: boolean
    signed?: boolean
    verified?: boolean | null
    signer?: string | null
    signerAddresses?: string[]
    reason?: string
    subject?: string
    issuer?: string
    notAfter?: string
    authority?: string
    notChecked?: string[]
    revocationChecked?: boolean
    revocationExpires?: number
    certificateChanged?: { issuer: string, notAfter: string }
    error?: string
    armored?: string
    keyIds?: string[]
    gnupgKey?: string
    via?: string
    outside?: { text: string; html: boolean }
  }
  date: string
  offlinePageDate?: string
  flags: string[]
  attachments?: Attachment[]
  folder: string
  headers: Record<string, string>
  messageId?: string
  inReplyTo?: string
  references?: string[]
  replyTo?: string[]
  unsubscribe?: UnsubscribeHeader | null
  auth?: AuthInfo | null
  invitation?: Invitation | null
  events?: FoundEvent[]
}

export interface Attachment {
  id?: string
  filename: string
  contentType: string
  size: number
  contentId?: string
  inline?: boolean
  encrypted?: boolean
  outside?: boolean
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
  aliases?: { email: string, name: string }[]
  catchAll?: string
  color?: string
  davUrl?: string
  davUser?: string
  davPass?: string
  davPlainOk?: string
  passwordLocked?: boolean
  cachedMail?: boolean
}

export interface Folder {
  id: string
  name: string
  parentId?: string | null
  specialUse?: string
  delimiter?: string | null
  noselect?: boolean
  unseen?: number
  exists?: number
}

export interface ComposeDraft {
  inReplyTo?: string
  references?: string
  bodyHtml?: string
  uid?: string
  takenBack?: boolean
  draftSaveId?: string
  attachments: OutboundAttachment[]
  outboxId?: number
  account?: string
  scheduledId?: string
  from?: string
  sendId?: string
  attemptedAt?: string
}

export interface State {
  accounts: MailAccount[]
  activeAccountId: string | null
  folders: Folder[]
  activeFolder: string
  unified: boolean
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
  composeAccount: string | null
  isLoading: boolean
  error: string | null
  refreshInterval: RefreshMode
}

const initialState: State = {
  accounts: [],
  activeAccountId: null,
  folders: [],
  activeFolder: 'INBOX',
  unified: false,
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
  composeAccount: null,
  isLoading: false,
  error: null,
  refreshInterval: 'instant',
}

export const store = writable<State>(initialState)

store.subscribe((s) => {
  const active = s.accounts.find(a => a.id === s.activeAccountId) ?? null
  setActiveAccountEmail(active?.email ?? null)
})

export function setActiveAccount(id: string | null) {
  store.update(s => ({ ...s, activeAccountId: id, unified: false }))
}
export function focusAccountOf(messageId: string) {
  const s = get(store)
  const owner = ownerOf(messageId)
  const account = owner ? s.accounts.find(a => a.email === owner) : undefined
  if (account && account.id !== s.activeAccountId) store.update(x => ({ ...x, activeAccountId: account.id }))
}
export function listScope(): string | null {
  const s = get(store)
  return s.unified ? 'all inboxes' : s.activeAccountId
}
export function showAllInboxes() {
  store.update(s => ({ ...s, unified: true, activeFolder: 'INBOX', messages: [], selectedMessageId: null, selectedIds: [], selectionAnchorId: null }))
}
export function addAccount(account: MailAccount) {
  store.update(s => ({ ...s, accounts: [...s.accounts, account], activeAccountId: account.id }))
}
export function setAccounts(accounts: MailAccount[], preferredId: string | null = null) {
  const has = (id: string | null) => !!id && accounts.some(a => a.id === id)
  store.update(s => ({
    ...s,
    accounts,
    activeAccountId: has(s.activeAccountId)
      ? s.activeAccountId
      : has(preferredId) ? preferredId : (accounts[0]?.id ?? null)
  }))
}
export function updateAccount(account: MailAccount) {
  store.update(s => ({
    ...s,
    accounts: s.accounts.map(a => (a.id === account.id ? account : a))
  }))
}
export function removeAccount(id: string) {
  store.update(s => ({
    ...s,
    accounts: s.accounts.filter(a => a.id !== id),
    activeAccountId: s.activeAccountId === id ? null : s.activeAccountId
  }))
}

export function getActiveAccount(): MailAccount | null {
  const s = get(store)
  return s.accounts.find(a => a.id === s.activeAccountId) ?? null
}
function uniqueById<T extends { id: string, folder?: string }>(list: T[], what: string, source = 'unknown'): T[] {
  const seen = new Set<string>()
  const unique = list.filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)))
  if (unique.length === list.length) return list
  const repeated = list.filter((item, i) => list.findIndex((o) => o.id === item.id) !== i)
  console.error(`duplicate ${what} ids: ${repeated.map((d) => `${d.id} (${d.folder ?? '?'})`).join(', ')}; active folder ${getState().activeFolder}; from ${source}`, new Error().stack)
  return unique
}

export function setFolders(folders: Folder[]) {
  store.update(s => ({ ...s, folders: uniqueById(folders, 'folder') }))
}
export function adjustUnseen(folderId: string, delta: number) {
  store.update(s => ({
    ...s,
    folders: s.folders.map(f => (f.id === folderId && typeof f.unseen === 'number'
      ? { ...f, unseen: Math.max(0, f.unseen + delta) }
      : f))
  }))
}
export function setActiveFolder(folder: string) {
  store.update(s => ({ ...s, unified: false, activeFolder: folder, messages: [], selectedMessageId: null, selectedIds: [], selectionAnchorId: null }))
}
export function selectMessage(id: string | null) {
  store.update(s => ({ ...s, selectedMessageId: id, selectedIds: id ? [id] : [], selectionAnchorId: id }))
}
export function extendSelectionTo(id: string) {
  store.update(s => {
    const ids = s.messages.map(m => m.id)
    const anchor = s.selectionAnchorId && ids.includes(s.selectionAnchorId) ? s.selectionAnchorId : s.selectedMessageId
    const a = anchor ? ids.indexOf(anchor) : -1
    const b = ids.indexOf(id)
    if (a === -1 || b === -1) {
      return { ...s, selectedMessageId: id, selectedIds: [id], selectionAnchorId: anchor ?? id }
    }
    const [lo, hi] = a <= b ? [a, b] : [b, a]
    return { ...s, selectedMessageId: id, selectedIds: ids.slice(lo, hi + 1) }
  })
}
export function toggleSelection(id: string) {
  store.update(s => {
    if (!s.selectedIds.includes(id)) return { ...s, selectedMessageId: id, selectedIds: [...s.selectedIds, id], selectionAnchorId: id }
    const selectedIds = s.selectedIds.filter(x => x !== id)
    const selectedMessageId = s.selectedMessageId === id ? (selectedIds.at(-1) ?? null) : s.selectedMessageId
    return { ...s, selectedMessageId, selectedIds, selectionAnchorId: selectedMessageId }
  })
}
export function setMessages(messages: MailMessage[], source = 'unknown', { trimSelection = false, showMissing = false } = {}) {
  const rows = uniqueById(messages, 'message', source)
  store.update(s => {
    if (!trimSelection) return { ...s, messages: rows }
    const ids = new Set(rows.map(m => m.id))
    const selectedIds = s.selectedIds.filter(id => ids.has(id))
    const selectedMessageId = s.selectedMessageId && (showMissing || ids.has(s.selectedMessageId)) ? s.selectedMessageId : null
    const selectionAnchorId = s.selectionAnchorId && ids.has(s.selectionAnchorId) ? s.selectionAnchorId : selectedIds.at(-1) ?? null
    return { ...s, messages: rows, selectedIds, selectedMessageId, selectionAnchorId }
  })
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
export function expireSmimeChecks() {
  store.update((s) => ({
    ...s,
    messages: s.messages.map((m): MailMessage => m.pgp?.kind === 'smime' && m.pgp.verified
      ? { ...m, pgp: { ...m.pgp, verified: null, revocationChecked: false, reason: 'revocation_unknown' } }
      : m)
  }))
}

export function clearDecryptedMessages(kind: 'pgp' | 'smime', account: string) {
  const target = account.toLowerCase()
  store.update((s) => {
    const active = s.accounts.find((a) => a.id === s.activeAccountId)?.email || ''
    const messages = s.messages.map((m): MailMessage => {
      if (!m.pgp?.decrypted || (m.pgp.kind ?? 'pgp') !== kind) return m
      if ((ownerOf(m.id) || active).toLowerCase() !== target) return m
      const pgp = { encrypted: true, decrypted: false, error: kind + '_locked' }
      return {
        ...m, body: '', bodyHtml: '', snippet: '', attachments: [], invitation: null, events: [],
        pgp: kind === 'smime' ? { ...pgp, kind } : pgp
      }
    })
    return { ...s, messages }
  })
}
export function deleteMessages(ids: string[], { selectNext = true }: { selectNext?: boolean } = {}) {
  store.update(s => {
    const remove = new Set(ids)
    if (![...remove].some(id => s.messages.some(m => m.id === id))) return s
    const activeIdx = s.messages.findIndex(m => m.id === s.selectedMessageId)
    const messages = s.messages.filter(m => !remove.has(m.id))
    let selectedMessageId = s.selectedMessageId
    let selectedIds = s.selectedIds.filter(id => !remove.has(id))
    if (selectedMessageId && remove.has(selectedMessageId)) {
      const next = selectNext ? (messages[activeIdx] ?? messages[messages.length - 1] ?? null) : null
      selectedMessageId = next ? next.id : null
      selectedIds = next ? [next.id] : []
    }
    const selectionAnchorId = s.selectionAnchorId && remove.has(s.selectionAnchorId) ? selectedMessageId : s.selectionAnchorId
    return { ...s, messages, selectedMessageId, selectedIds, selectionAnchorId }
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
export function setComposeAccount(email: string | null) {
  store.update(s => ({ ...s, composeAccount: email }))
}
export function setComposeDraft(draft: ComposeDraft | null) {
  store.update(s => ({ ...s, composeDraft: draft }))
}
export function restoreMessage(message: MailMessage, index: number) {
  store.update(s => {
    if (s.messages.some(m => m.id === message.id)) return s
    const messages = [...s.messages]
    messages.splice(Math.min(Math.max(0, index), messages.length), 0, message)
    return { ...s, messages }
  })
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
    composeDraft: null,
    composeAccount: null
  }))
}
export function getState(): State {
  return get(store)
}
