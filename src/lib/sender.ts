import type { Folder } from '../store'
import { recipientAddress } from './recipients'
import { isSentName, sentFolder } from '../../server/lib/sentFolder.js'

export interface Alias { email: string, name: string }
export interface SenderAccount { email: string, aliases?: Alias[], catchAll?: string }

const lower = (v: string) => v.toLowerCase()

export function isOwnSender(account: SenderAccount, address: string): boolean {
  const a = lower(address)
  if (a === lower(account.email) || account.aliases?.some((x) => lower(x.email) === a)) return true
  if (!account.catchAll) return false
  const [local, domain, extra] = a.split('@')
  if (!local || !domain || extra !== undefined) return false
  return lower(account.catchAll).split('\n').includes(domain)
}

export function replySender(account: SenderAccount | undefined, msg: { from?: string, fromAddress?: string, to?: string[], cc?: string[], folder?: string }, folders: readonly Folder[] = []): string {
  if (!account) return ''
  const addressed = [...(msg.to ?? []), ...(msg.cc ?? [])].map((r) => recipientAddress(r)).filter(Boolean)
  const sent = msg.fromAddress || recipientAddress(msg.from ?? '')
  const listed = isOwnSender({ ...account, catchAll: '' }, sent)
  const mailbox = sentFolder(folders.filter((f) => !f.noselect))
  const isSent = mailbox ? mailbox.id === msg.folder : !folders.some((f) => f.id === msg.folder) && isSentName(msg.folder?.replace(/^INBOX[./]/i, ''))
  const own = listed || (isSent && isOwnSender(account, sent))
  const all = own ? [sent, ...addressed] : addressed
  if (all.some((a) => lower(a) === lower(account.email))) return ''
  return all.find((a) => isOwnSender(account, a)) ?? ''
}

export function senderOptions(account: SenderAccount | undefined, chosen: string): string[] {
  if (!account) return []
  const all = [account.email, ...(account.aliases ?? []).map((a) => a.email), ...(chosen && isOwnSender(account, chosen) ? [chosen] : [])]
  return [...new Map(all.map((a) => [lower(a), a])).values()]
}

export function parseAliases(text: string): Alias[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const named = /^(.*?)<([^<>]*)>$/.exec(line)
    return named ? { name: named[1].trim().replace(/^"(.*)"$/, '$1'), email: named[2].trim() } : { name: '', email: line }
  })
}

export const aliasText = (aliases: Alias[] | undefined) => (aliases ?? []).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join('\n')
