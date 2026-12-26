import { apiFetch } from '../api'
import { accountHeaders } from './accountHeader'

const API_BASE = import.meta.env.VITE_API_URL || ''

export type PublishState = 'unpublished' | 'pending' | 'published' | 'revoked'
export interface Uploaded { token: string, status: Record<string, PublishState> }
export interface WkdEntry { address: string, name: string, advanced: string, direct: string, advancedPolicy: string, directPolicy: string }
export interface Recovery { phrase: string, file: string }
export type Restored = { restored: true } | { restored: false, exists: string }

const keyPath = (fingerprint: string) => `${API_BASE}/api/pgp/keys/${encodeURIComponent(fingerprint)}`

async function answer<T>(request: Promise<Response>, what: string): Promise<T> {
  const r = await request
  const d: (T & { error?: string }) | null = await r.json().catch(() => null)
  if (!r.ok || !d) throw new Error(d?.error || `${what} failed (${r.status})`)
  return d
}

const post = <T>(url: string, body: unknown, what: string, account?: string | null): Promise<T> =>
  answer<T>(apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...accountHeaders(account) }, body: JSON.stringify(body) }), what)

export const uploadKey = (fingerprint: string, account?: string | null) =>
  post<Uploaded>(`${keyPath(fingerprint)}/publish`, { confirm: true }, 'The upload', account)

export const sendVerification = (fingerprint: string, token: string, address: string, account?: string | null) =>
  post<Pick<Uploaded, 'status'>>(`${keyPath(fingerprint)}/publish/verify`, { confirm: true, token, addresses: [address] }, 'Asking for the confirmation mail', account)

export const wkdList = async (fingerprint: string, account?: string | null) =>
  (await answer<{ entries: WkdEntry[] }>(apiFetch(`${keyPath(fingerprint)}/wkd`, { headers: accountHeaders(account) }), 'Reading the directory paths')).entries

export const wkdKey = (fingerprint: string, address: string, account?: string | null) =>
  apiFetch(`${keyPath(fingerprint)}/wkd/key?address=${encodeURIComponent(address)}`, { headers: accountHeaders(account) })

export const createRecoveryFile = (fingerprint: string, passphrase: string, account?: string | null) =>
  post<Recovery>(`${keyPath(fingerprint)}/recovery`, { passphrase }, 'Creating the recovery file', account)

export const restoreKey = (data: { file: string, phrase: string, passphrase: string, replace?: boolean }, account?: string | null) =>
  post<Restored>(`${API_BASE}/api/pgp/restore`, data, 'The restore', account)
