import { formatDateTime } from './dateFormat'
import type { MailMessage } from '../store'
import { getState, setComposeAccount, clearCompose, setComposeTo, setComposeCc, setComposeSubject, setComposeReplyTo, setComposeForward, setComposeOriginalMessage, setComposing } from '../store'
import { recipientAddress } from './recipients'
import { isOwnSender, replySender } from './sender'
import { ownerOf } from './mailRef'
import { AccountAPI } from '../api'
import { cleanBody, plainHtml } from './composePaste'
import { sanitizeHtml } from './sanitizeHtml'
import { safeView } from './safeView'

export type ReplyMode = 'reply' | 'replyAll' | 'forward'

export type Original = Pick<MailMessage, 'id' | 'from' | 'to' | 'subject' | 'body' | 'date'> &
  Partial<Pick<MailMessage, 'fromAddress' | 'cc' | 'bodyHtml' | 'messageId' | 'references' | 'replyTo' | 'attachments' | 'folder'>>

const PREFIX = { reply: 'Re:', replyAll: 'Re:', forward: 'Fwd:' } as const

export function prefixSubject(subject: string, mode: ReplyMode): string {
  const s = (subject || '').trim()
  const already = mode === 'forward' ? /^(fwd?|wg):/i : /^(re|aw):/i
  return already.test(s) ? s : `${PREFIX[mode]} ${s}`.trim()
}

export function formatAddress(name: string | undefined, address: string): string {
  const n = (name || '').trim()
  if (!n || n.toLowerCase() === address.toLowerCase()) return address
  return /[",;<>@()[\]\\:]/.test(n) ? `"${n.replace(/(["\\])/g, '\\$1')}" <${address}>` : `${n} <${address}>`
}

export function replyRecipients(msg: Original, mode: ReplyMode, own: string[]): { to: string[]; cc: string[] } {
  if (mode === 'forward') return { to: [], cc: [] }
  const mine = new Set(own.map((a) => a.toLowerCase()))
  const seen = new Set<string>()
  const take = (list: string[]) => list.filter((r) => {
    const a = recipientAddress(r).toLowerCase()
    if (!a || mine.has(a) || seen.has(a)) return false
    seen.add(a)
    return true
  })
  const senderAddr = msg.fromAddress || recipientAddress(msg.from || '')
  const sender = msg.replyTo && msg.replyTo.length ? msg.replyTo : [formatAddress(msg.from, senderAddr)]
  const fromMe = mine.has(senderAddr.toLowerCase())
  const to = take(fromMe ? [...(msg.to || [])] : sender)
  if (mode === 'reply') {
    return { to: fromMe ? to.slice(0, 1) : to, cc: [] }
  }
  const moreTo = take(fromMe ? [] : [...(msg.to || [])])
  const cc = take([...(msg.cc || [])])
  return { to: [...to, ...moreTo], cc }
}

export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<(p|div|h[1-6]|li|tr|blockquote)[\s>]/gi, '\n$&')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '$&\n'),
    'text/html'
  )
  doc.querySelectorAll('script, style, head').forEach((n) => n.remove())
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
}

function originalText(msg: Original): string {
  const text = msg.body?.trim() ? msg.body : (msg.bodyHtml ? htmlToText(msg.bodyHtml) : '')
  return text.replace(/\r\n/g, '\n').trimEnd()
}

function when(date: string): string {
  const d = new Date(date)
  return Number.isNaN(d.getTime()) ? date : formatDateTime(d)
}

function forwardHead(msg: Original, sender: string): string[] {
  const head = [
    '---------- Forwarded message ----------',
    `From: ${sender}`,
    `Date: ${when(msg.date)}`,
    `Subject: ${msg.subject || ''}`,
    `To: ${(msg.to || []).join(', ')}`
  ]
  if (msg.cc && msg.cc.length) head.push(`Cc: ${msg.cc.join(', ')}`)
  return head
}

export function quoteOriginal(msg: Original, mode: ReplyMode): string {
  const sender = formatAddress(msg.from, msg.fromAddress || recipientAddress(msg.from || ''))
  const text = originalText(msg)
  if (mode === 'forward') return forwardHead(msg, sender).join('\n') + '\n\n' + text
  const quoted = text.split('\n').map((l) => (l.startsWith('>') ? '>' + l : l ? '> ' + l : '>')).join('\n')
  return `On ${when(msg.date)}, ${sender} wrote:\n${quoted}`
}

export function quoteOriginalHtml(msg: Original, mode: ReplyMode): string {
  if (!msg.bodyHtml) return ''
  const content = cleanBody(safeView(sanitizeHtml(msg.bodyHtml)))
  if (!content) return ''
  const sender = formatAddress(msg.from, msg.fromAddress || recipientAddress(msg.from || ''))
  if (mode === 'forward') return `<div>${plainHtml(forwardHead(msg, sender).join('\n'))}</div><br><div>${content}</div>`
  return `<div>${plainHtml(`On ${when(msg.date)}, ${sender} wrote:`)}</div><blockquote>${content}</blockquote>`
}

export function threadHeaders(msg: Original, mode: ReplyMode): { inReplyTo?: string; references?: string } {
  if (mode === 'forward' || !msg.messageId) return {}
  const refs = [...(msg.references || []), msg.messageId].filter((r, i, a) => r && a.indexOf(r) === i)
  return { inReplyTo: msg.messageId, references: refs.join(' ') }
}

async function ownAddresses(): Promise<string[]> {
  const known = getState().accounts.flatMap((a) => [a.email, ...(a.aliases ?? []).map((x) => x.email)])
  if (known.length) return known
  try {
    const list = await AccountAPI.list()
    return Array.isArray(list) ? list.map((a: { email: string }) => a.email) : []
  } catch {
    return []
  }
}

export async function startReply(msg: MailMessage, mode: ReplyMode) {
  const { accounts, activeAccountId, folders } = getState()
  const account = accounts.find((a) => (ownerOf(msg.id) ? a.email === ownerOf(msg.id) : a.id === activeAccountId))
  const own = mode === 'forward' ? [] : await ownAddresses()
  if (account && mode !== 'forward') {
    const answering = replySender(account, msg, folders)
    if (answering) own.push(answering)
    for (const recipient of [...msg.to, ...(msg.cc ?? [])]) {
      const address = recipientAddress(recipient)
      if (isOwnSender(account, address)) own.push(address)
    }
  }
  const { to, cc } = replyRecipients(msg, mode, own)
  clearCompose()
  setComposeAccount(account?.email ?? null)
  setComposeTo(to)
  setComposeCc(cc)
  setComposeSubject(prefixSubject(msg.subject, mode))
  setComposeReplyTo(mode === 'forward' ? null : msg.id)
  setComposeForward(mode === 'forward')
  setComposeOriginalMessage(msg)
  setComposing(true)
}
