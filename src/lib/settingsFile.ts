import type { Signature } from './signature'
import type { Alias } from './sender'
import { ACCOUNT_COLORS } from './accountColor'

const FORMAT = 'leoposta-settings'
const VERSION = 1
export const MAX_SETTINGS_BYTES = 5_000_000
const MACHINE_BOUND = new Set(['downloadDir', 'success'])
const TEXT = ['name', 'imapHost', 'smtpHost', 'imapUser', 'smtpUser', 'davUrl', 'davUser'] as const

export interface FileAccount {
  email: string
  name: string
  imapHost: string
  imapPort: number
  imapTls: boolean
  smtpHost: string
  smtpPort: number
  smtpTls: boolean
  imapUser: string
  smtpUser: string
  davUrl: string
  davUser: string
  signature: Signature | null
  aliases: Alias[]
  catchAll: string
  color: string
  calendar: string
  addressBook: string
}

export interface SettingsData {
  preferences: Record<string, unknown>
  rules: unknown[] | null
  notifications: { enabled: boolean, folders: Record<string, string[]> } | null
  accounts: FileAccount[]
}

type Raw = Record<string, unknown>

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown) => (typeof v === 'string' ? v : '')

function signatureOf(v: unknown): Signature | null {
  if (!isObject(v)) return null
  return { enabled: v.enabled === true, text: text(v.text), position: v.position === 'after_quote' ? 'after_quote' : 'standard' }
}

function accountOf(v: unknown): FileAccount | null {
  if (!isObject(v) || !text(v.email).includes('@')) return null
  const port = (p: unknown, fallback: number) => (Number.isInteger(p) && Number(p) > 0 && Number(p) < 65536 ? Number(p) : fallback)
  const texts = Object.fromEntries(TEXT.map((k) => [k, text(v[k])])) as Record<typeof TEXT[number], string>
  return {
    email: text(v.email).trim(),
    ...texts,
    davUrl: texts.davUrl ? withoutCredentials(texts.davUrl) : '',
    imapPort: port(v.imapPort, 993),
    imapTls: v.imapTls !== false,
    smtpPort: port(v.smtpPort, 465),
    smtpTls: v.smtpTls !== false,
    signature: signatureOf(v.signature),
    aliases: (Array.isArray(v.aliases) ? v.aliases : []).filter(isObject).map((a) => ({ email: text(a.email), name: text(a.name) })).filter((a) => a.email.includes('@')),
    catchAll: text(v.catchAll),
    color: ACCOUNT_COLORS.find((c) => c === v.color) ?? '',
    calendar: text(v.calendar),
    addressBook: text(v.addressBook),
  }
}

function withoutCredentials(url: string): string {
  try {
    const parsed = new URL(url)
    if (!parsed.username && !parsed.password) return url
    parsed.username = ''
    parsed.password = ''
    return parsed.href
  } catch {
    return ''
  }
}

function uniqueByEmail(accounts: FileAccount[]): FileAccount[] {
  return [...new Map(accounts.map((a) => [a.email.toLowerCase(), a])).values()]
}

const portable = (preferences: unknown) => Object.fromEntries(Object.entries(isObject(preferences) ? preferences : {}).filter(([k]) => !MACHINE_BOUND.has(k)))

export function buildSettingsFile(data: { preferences: object, rules: unknown[], notifications: object, accounts: object[], defaults: Record<string, object> }, now: Date): string {
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    exported: now.toISOString(),
    preferences: portable(data.preferences),
    rules: data.rules,
    notifications: data.notifications,
    accounts: data.accounts.map((a) => accountOf({ ...a, ...data.defaults[(a as { email: string }).email] })),
  }, null, 2)
}

function notificationsOf(v: unknown): SettingsData['notifications'] {
  if (!isObject(v) || typeof v.enabled !== 'boolean' || !isObject(v.folders)) return null
  const lists = Object.entries(v.folders).filter((e): e is [string, string[]] => Array.isArray(e[1]) && e[1].every((f) => typeof f === 'string'))
  return { enabled: v.enabled, folders: Object.fromEntries(lists) }
}

export function parseSettingsFile(content: string): SettingsData {
  if (content.length > MAX_SETTINGS_BYTES) throw new Error('The file is too large to be a settings file.')
  let raw: unknown
  try { raw = JSON.parse(content) } catch { raw = null }
  if (!isObject(raw) || raw.format !== FORMAT) throw new Error('This is not a Leoposta settings file.')
  if (raw.version !== VERSION) throw new Error('The file comes from a newer version of Leoposta.')
  return {
    preferences: portable(raw.preferences),
    rules: Array.isArray(raw.rules) ? raw.rules : null,
    notifications: notificationsOf(raw.notifications),
    accounts: uniqueByEmail((Array.isArray(raw.accounts) ? raw.accounts : []).map(accountOf).filter((a) => a !== null)),
  }
}
