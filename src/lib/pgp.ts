import { apiFetch, ApiError, MailAPI } from '../api'
import { accountHeaders } from './accountHeader'
import { getState, updateMessage, type MailMessage } from '../store'
import { smimeVerdict } from './smime'

export interface PgpOwnKey {
  fingerprint: string
  keyIds: string[]
  userIds: { name: string, email: string }[]
  hasPassphrase: boolean
  unlocked: boolean
  isDefault: boolean
}

export interface PgpStatus {
  account?: string | null
  hasPrivateKey: boolean
  hasPublicKey: boolean
  hasPassphrase: boolean
  unlocked: boolean
  fingerprint?: string | null
  userIds?: { name: string, email: string }[]
  keys?: PgpOwnKey[]
}

export interface GnupgState {
  available: boolean
  enabled: boolean | null
  keys: { fingerprint: string, userIds: string[] }[]
}

export interface PgpPublicKey { fingerprint: string, userIds: { name: string, email: string }[], canEncrypt: boolean }

export interface PgpSendOptions { sign: boolean, encrypt: boolean }

const API_BASE = import.meta.env.VITE_API_URL || ''

function forAccount(account?: string | null): Record<string, string> {
  return accountHeaders(account)
}

export async function pgpStatus(account?: string | null): Promise<PgpStatus> {
  const r = await apiFetch(`${API_BASE}/api/pgp/status`, { headers: forAccount(account) })
  if (!r.ok) throw new Error(`PGP status failed (${r.status})`)
  return r.json()
}

export async function pgpUnlock(passphrase: string, account?: string | null): Promise<void> {
  if (!passphrase) throw new Error('Enter the passphrase of your private key')
  const r = await apiFetch(`${API_BASE}/api/pgp/unlock`, { method: 'POST', headers: forAccount(account), body: JSON.stringify({ passphrase }) })
  if (r.ok) return
  const body = await r.json().catch(() => ({} as { error?: string }))
  if (r.status === 401) throw new Error('Wrong passphrase. The key stays locked.')
  if (r.status === 429) throw new Error('Too many wrong passphrases. Wait a minute and try again.')
  if (r.status === 404) throw new Error('No private key is stored for this account. Add it in Settings → PGP.')
  throw new Error(body.error || `Unlock failed (${r.status})`)
}

export async function pgpLock(account?: string | null): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/lock`, { method: 'POST', headers: forAccount(account) })
  if (!r.ok) throw new Error(`Lock failed (${r.status})`)
  for (const m of getState().messages) {
    if (m.pgp?.decrypted && m.pgp.kind !== 'smime') {
      updateMessage(m.id, { body: '', bodyHtml: '', attachments: [], pgp: { encrypted: true, decrypted: false, error: 'pgp_locked' } })
    }
  }
}

export async function pgpPublicKeys(): Promise<PgpPublicKey[]> {
  const r = await apiFetch(`${API_BASE}/api/pgp/publics`)
  if (!r.ok) throw new Error(`Listing public keys failed (${r.status})`)
  return (await r.json()).keys || []
}

export async function pgpRemovePublicKey(fingerprint: string): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/publics/${encodeURIComponent(fingerprint)}`, { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(`Removing the key failed (${r.status})`)
}

export interface FoundKey { address: string, found: boolean, unreachable: boolean, source?: string, fingerprint?: string }

export async function pgpFindOnline(recipients: string[]): Promise<FoundKey[]> {
  const r = await apiFetch(`${API_BASE}/api/pgp/find`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ recipients: recipients.slice(0, 20) }) })
  const d: { results?: FoundKey[], error?: string } | null = await r.json().catch(() => null)
  if (!r.ok || !d?.results) throw new Error(d?.error || `The key search failed (${r.status})`)
  return d.results
}

export function foundNotes(results: FoundKey[]): string {
  return results.map((r) => r.found
    ? `${r.address}: key ${(r.fingerprint ?? '').slice(-16)} from ${r.source}`
    : r.unreachable ? `${r.address}: the search is incomplete, a server did not answer` : `${r.address}: no key published`).join(' · ')
}

export async function pgpLookup(recipients: string[], account?: string | null): Promise<{ found: string[], missing: string[] }> {
  const r = await apiFetch(`${API_BASE}/api/pgp/lookup`, { method: 'POST', headers: forAccount(account), body: JSON.stringify({ recipients }) })
  if (!r.ok) throw new Error(`Looking up PGP keys failed (${r.status})`)
  return r.json()
}

export function pgpSendProblem(
  opts: PgpSendOptions,
  status: PgpStatus | null,
  missing: string[],
  { scheduled = false, accountEmail = '' }: { scheduled?: boolean, accountEmail?: string } = {}
): string | 'locked' | null {
  if (!opts.sign && !opts.encrypt) return null
  if (scheduled) return 'Signed or encrypted mail cannot be scheduled yet. Send it now, or turn off Sign/Encrypt.'
  if (!status?.hasPrivateKey) {
    return `No PGP key is set up for ${accountEmail || 'this account'}. Add it in Settings → PGP${opts.encrypt && !opts.sign ? ' (mail is also encrypted to your own key so the copy in Sent stays readable)' : ''}.`
  }
  if (opts.encrypt && missing.length) {
    return `No PGP public key for ${missing.join(', ')}. Import their key in Settings → PGP, or turn off Encrypt.`
  }
  if (opts.sign && status.hasPassphrase && !status.unlocked) return 'locked'
  return null
}

export async function reloadMessage(id: string, folder: string, onGone?: (id: string) => void): Promise<void> {
  let data
  try {
    data = await MailAPI.message(id, folder)
  } catch (e) {
    if (onGone && e instanceof ApiError && e.status === 404) { onGone(id); return }
    throw e
  }
  if (data) updateMessage(id, { body: data.body, bodyHtml: data.bodyHtml, pgp: data.pgp, attachments: data.attachments, cc: data.cc, bcc: data.bcc, invitation: data.invitation ?? null })
}

export async function pgpRemoveOwnKey(fingerprint: string, account?: string | null): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/keys/${encodeURIComponent(fingerprint)}`, { method: 'DELETE', headers: forAccount(account) })
  if (!r.ok && r.status !== 404) throw new Error(`Removing the key failed (${r.status})`)
}

export async function pgpCreateKey(passphrase: string, account?: string | null): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...forAccount(account) }, body: JSON.stringify({ passphrase }) })
  if (!r.ok) {
    const d: { error?: string } | null = await r.json().catch(() => null)
    throw new Error(d?.error || `Creating the key failed (${r.status})`)
  }
}

export const pgpKeyFile = (fingerprint: string, part: 'private' | 'public', account?: string | null): Promise<Response> =>
  apiFetch(`${API_BASE}/api/pgp/keys/${encodeURIComponent(fingerprint)}/export?part=${part}`, { headers: forAccount(account) })

export async function pgpSetDefaultKey(fingerprint: string, account?: string | null): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/keys/${encodeURIComponent(fingerprint)}/default`, { method: 'PUT', headers: forAccount(account) })
  if (!r.ok) throw new Error(`Changing the default key failed (${r.status})`)
}

export async function gnupgState(): Promise<GnupgState> {
  const r = await apiFetch(`${API_BASE}/api/pgp/gnupg`)
  if (!r.ok) throw new Error(`GnuPG state failed (${r.status})`)
  return r.json()
}

export async function setGnupg(enabled: boolean): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/pgp/gnupg`, { method: 'PUT', body: JSON.stringify({ enabled }) })
  if (!r.ok) throw new Error(`Saving the GnuPG setting failed (${r.status})`)
}

export interface SignatureVerdict { trusted: boolean, label: string, who: string }

export function signatureVerdict(
  sig: NonNullable<MailMessage['pgp']>,
  fromAddress: string | undefined
): SignatureVerdict {
  if (sig.kind === 'smime') return smimeVerdict(sig, fromAddress)
  const key = sig.signer ? sig.signer.toUpperCase() : ''
  const who = key ? `Key ID ${key}` : ''
  if (sig.verified === false) return { trusted: false, label: '✕ signature invalid', who }
  if (sig.verified !== true) return { trusted: false, label: 'signed (not verified, unknown key)', who }
  const from = (fromAddress || '').trim().toLowerCase()
  const addresses = sig.signerAddresses || []
  const match = addresses.find((a) => a.toLowerCase() === from)
  if (match) return { trusted: true, label: '✓ signature verified', who: `Signed by ${match}` }
  if (addresses.length) return { trusted: false, label: `⚠ Signed by ${addresses.join(', ')}, not by the sender`, who }
  return { trusted: false, label: `⚠ Signed by ${key ? `key ${key}` : 'an unknown key'}, not confirmed as the sender`, who }
}
