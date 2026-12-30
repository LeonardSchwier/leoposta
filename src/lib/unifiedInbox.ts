import type { MailMessage } from '../store'
import { rowId } from './mailRef'
import { appendPage, keepOlderPages } from './listSync'

export interface InboxSource {
  email: string
  messages: MailMessage[]
  total: number
  more: boolean
  offline: boolean
  error: string
}

export interface InboxAccount { email: string, passwordLocked?: boolean, cachedMail?: boolean }
export const mailUnavailable = (account?: InboxAccount) => !!account?.passwordLocked && !account.cachedMail

export type FetchInbox = (email: string, offset: number) => Promise<{ messages?: MailMessage[], total?: number, offline?: boolean, ruleActions?: number }>

export type InboxPage = 'first' | 'refresh' | 'next'

const emptySource = (email: string): InboxSource => ({ email, messages: [], total: 0, more: false, offline: false, error: '' })

const time = (m: MailMessage) => Date.parse(m.date) || 0

const oldest = (s: InboxSource) => s.messages.reduce((min, m) => Math.min(min, time(m)), Infinity)

const canPage = (s: InboxSource) => s.more && !s.error

function horizon(sources: readonly InboxSource[]): number {
  return Math.max(-Infinity, ...sources.filter((s) => canPage(s) && s.messages.length).map(oldest))
}

export function visibleMessages(sources: readonly InboxSource[]): MailMessage[] {
  const from = horizon(sources)
  return sources.flatMap((s) => s.messages).filter((m) => time(m) >= from).sort((a, b) => time(b) - time(a))
}

export const hasMoreMessages = (sources: readonly InboxSource[]) => sources.some(canPage)

export function syncSources(sources: readonly InboxSource[], shown: ReadonlySet<string>, current: readonly MailMessage[], keepFresh = false): InboxSource[] {
  const now = new Map(current.map((m) => [m.id, m]))
  return sources.map((source) => {
    const messages = source.messages.flatMap((m) => {
      if (!shown.has(m.id)) return [m]
      const kept = now.get(m.id)
      return kept ? [keepFresh ? m : kept] : []
    })
    return { ...source, messages, total: Math.max(0, source.total - (source.messages.length - messages.length)) }
  })
}

async function loadSource(account: InboxAccount, previous: InboxSource, page: InboxPage, fetch: FetchInbox): Promise<{ source: InboxSource, ruleActions: number }> {
  if (mailUnavailable(account)) return { source: { ...emptySource(account.email), error: 'the password is locked' }, ruleActions: 0 }
  try {
    const data = await fetch(account.email, page === 'next' ? previous.messages.length : 0)
    const fresh = (data.messages ?? []).map((m) => ({ ...m, id: rowId(m.id, account.email) }))
    const total = typeof data.total === 'number' ? data.total : fresh.length
    const messages = page === 'next' ? appendPage(previous.messages, fresh)
      : page === 'refresh' ? keepOlderPages(previous.messages, fresh, total)
        : fresh
    const more = fresh.length > 0 && messages.length < total
    return { source: { email: account.email, messages, total, more, offline: data.offline === true, error: '' }, ruleActions: data.ruleActions ?? 0 }
  } catch (e) {
    const kept = page === 'first' ? emptySource(account.email) : previous
    return { source: { ...kept, error: e instanceof Error ? e.message : String(e) }, ruleActions: 0 }
  }
}

export async function loadInboxes(accounts: readonly InboxAccount[], sources: readonly InboxSource[], page: InboxPage, fetch: FetchInbox) {
  const limit = horizon(sources)
  const results = await Promise.all(accounts.map((account) => {
    const previous = sources.find((s) => s.email === account.email)
    if (page === 'next' && previous && !(canPage(previous) && oldest(previous) >= limit)) return { source: previous, ruleActions: 0 }
    return loadSource(account, previous ?? emptySource(account.email), previous ? page : 'first', fetch)
  }))
  return { sources: results.map((r) => r.source), ruleActions: results.reduce((n, r) => n + r.ruleActions, 0) }
}

export function inboxProblems(sources: readonly InboxSource[]): string {
  return sources.filter((s) => s.error).map((s) => `Could not load ${s.email}: ${s.error}`).join(' · ')
}

export function inboxNotice(sources: readonly InboxSource[]): string | null {
  const copies = sources.filter((s) => s.offline).map((s) => s.email)
  const offline = copies.length ? `Offline — showing the copy on this computer for ${copies.join(', ')}` : ''
  return [inboxProblems(sources), offline].filter(Boolean).join(' · ') || null
}
