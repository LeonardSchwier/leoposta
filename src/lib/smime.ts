import { apiFetch } from '../api'
import { accountHeaders } from './accountHeader'
import { encodeBase64 } from './attachments'
import { getActiveAccount, clearDecryptedMessages, expireSmimeChecks, type MailMessage } from '../store'

export interface SmimeCertificate {
  fingerprint: string
  subject: string
  issuer: string
  addresses: string[]
  notBefore: string
  notAfter: string
  canSign: boolean
  canEncrypt: boolean
  expired: boolean
  unlocked: boolean
}

export interface SmimeStatus {
  account: string | null
  hasCertificate: boolean
  canSign: boolean
  canEncrypt: boolean
  unlocked: boolean
  certificates: SmimeCertificate[]
}

export interface SmimeRecipient {
  address: string
  fingerprint: string
  subject: string
  issuer: string
  notAfter: string
  expired: boolean
  changed?: { issuer: string, notAfter: string }
}

export interface SmimeAuthority { fingerprint: string, subject: string, notAfter: string }
export interface SmimeRevocation { fingerprint: string, issuer: string, updated: number, expires: number, number: string }

type Json = { error?: string }

const API_BASE = import.meta.env.VITE_API_URL || ''
const MAX_FILE_BYTES = 256 * 1024

async function call<T>(method: string, path: string, what: string, { account, body }: { account?: string | null, body?: unknown } = {}): Promise<T> {
  const r = await apiFetch(`${API_BASE}/api/smime/${path}`, { method, headers: accountHeaders(account), ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const data = await r.json().catch(() => null) as (T & Json) | null
  if (!r.ok || !data) throw new Error(data?.error || `${what} failed (${r.status})`)
  return data
}

export const smimeStatus = (account?: string | null) => call<SmimeStatus>('GET', 'status', 'Reading the S/MIME certificates', { account })

export const smimeLookup = (recipients: string[], account?: string | null) =>
  call<{ found: string[], missing: string[] }>('POST', 'lookup', 'Looking up S/MIME certificates', { account, body: { recipients } })

export async function smimeUnlock(passphrase: string, account?: string | null): Promise<void> {
  const r = await apiFetch(`${API_BASE}/api/smime/unlock`, { method: 'POST', headers: accountHeaders(account), body: JSON.stringify({ passphrase }) })
  if (r.ok) return
  if (r.status === 401) throw new Error('Wrong passphrase. The key stays locked.')
  if (r.status === 429) throw new Error('Too many wrong passphrases. Wait a minute and try again.')
  if (r.status === 404) throw new Error('No S/MIME certificate is stored for this account. Import it in Settings → S/MIME.')
  const data = await r.json().catch(() => null) as Json | null
  throw new Error(data?.error || `Unlock failed (${r.status})`)
}

export async function smimeLock(account?: string | null): Promise<void> {
  const owner = account || getActiveAccount()?.email || ''
  await call('POST', 'lock', 'Locking the key', { account: owner })
  clearDecryptedMessages('smime', owner)
}

async function fileText(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) throw new Error('This file is too large for a certificate (256 KB at most)')
  if (!file.size) throw new Error('This file is empty')
  return encodeBase64(await file.arrayBuffer())
}

export async function smimeImport(file: File, password: string, passphrase: string, account?: string | null): Promise<SmimeStatus> {
  const body = { file: await fileText(file), password, passphrase }
  return (await call<{ state: SmimeStatus }>('POST', 'import', 'Importing the certificate', { account, body })).state
}

export const smimeRemove = (fingerprint: string, account?: string | null) =>
  call('DELETE', `certificates/${encodeURIComponent(fingerprint)}`, 'Removing the certificate', { account })

export const smimeRecipients = async () => (await call<{ recipients: SmimeRecipient[] }>('GET', 'recipients', 'Listing certificates')).recipients

export const smimeRemoveRecipient = ({ address, fingerprint }: SmimeRecipient) =>
  call('DELETE', `recipients/${encodeURIComponent(address)}/${encodeURIComponent(fingerprint)}`, 'Removing the certificate')

export const smimeAuthorities = async () => (await call<{ authorities: SmimeAuthority[] }>('GET', 'authorities', 'Listing certificate authorities')).authorities

export async function smimeAddAuthority(file: File, confirm?: string): Promise<SmimeAuthority> {
  return (await call<{ authority: SmimeAuthority }>('POST', 'authorities', 'Adding the certificate authority', { body: { file: await fileText(file), confirm } })).authority
}

export async function smimeRemoveAuthority(fingerprint: string) {
  await call('DELETE', `authorities/${encodeURIComponent(fingerprint)}`, 'Removing the certificate authority')
  expireSmimeChecks()
}

export const smimeRevocations = async () => (await call<{ revocations: SmimeRevocation[] }>('GET', 'revocations', 'Reading revocation lists')).revocations

export async function smimeAddList(file: File, issuer?: File) {
  const body = { file: await fileText(file), issuer: issuer && await fileText(issuer) }
  await call('POST', 'revocations', 'Importing the revocation list', { body })
  expireSmimeChecks()
}

export async function smimeRemoveList(fingerprint: string) {
  await call('DELETE', `revocations/${encodeURIComponent(fingerprint)}`, 'Removing the revocation list')
  expireSmimeChecks()
}

export const readableFingerprint = (fingerprint: string) => (fingerprint.match(/.{1,4}/g) || []).join(' ')

export function smimeSendProblem(
  opts: { sign: boolean, encrypt: boolean },
  status: SmimeStatus,
  missing: string[],
  { scheduled = false, accountEmail = '' }: { scheduled?: boolean, accountEmail?: string } = {}
): string | null {
  if (!opts.sign && !opts.encrypt) return null
  if (scheduled) return 'Signed or encrypted mail cannot be scheduled yet. Send it now, or turn off Sign/Encrypt.'
  const who = accountEmail || 'this account'
  if (!status.hasCertificate) return `No S/MIME certificate is set up for ${who}. Import it in Settings → S/MIME.`
  if ((opts.sign && !status.canSign) || (opts.encrypt && !status.canEncrypt)) {
    return `No certificate of ${who} can ${opts.sign && !status.canSign ? 'sign' : 'encrypt'} now: it is expired, is for another address, or does not allow it. See Settings → S/MIME.`
  }
  if (opts.encrypt && missing.length) {
    return `No valid S/MIME certificate for ${missing.join(', ')}. Leoposta learns it when you open a signed mail from them. Or turn off Encrypt.`
  }
  return opts.sign && !status.unlocked ? 'locked' : null
}

type Status = NonNullable<MailMessage['pgp']>

const NOT_VERIFIED: Record<string, string> = {
  untrusted: 'signed (not verified, unknown certificate authority)',
  revoked: 'signed (not verified, certificate revoked)',
  revocation_unknown: 'signed (not verified, revocation status unknown). Check the lists in Settings → S/MIME.',
  address: '⚠ signed with a certificate for another address, not the sender',
  expired: 'signed (not verified, the certificate is not valid today)',
  usage: 'signed (not verified, the certificate is not made for signing mail)',
  weak_algorithm: 'signed (not verified, outdated algorithm)',
  no_certificate: 'signed (not verified, the certificate is missing)',
  outside_encryption: 'signed around the encrypted text (not verified: anyone could have added this signature)',
  several_signers: 'signed (not verified, several signers)',
  no_signer: 'not signed: the signature names no signer',
  not_checked: 'signed (not verified, the check took too long)'
}

function certificateText(sig: Status): string {
  if (!sig.subject) return ''
  const owner = sig.signerAddresses?.length ? `${sig.subject} (${sig.signerAddresses.join(', ')})` : sig.subject
  return `Certificate of ${owner}, issued by ${sig.issuer}`
}

export function smimeVerdict(sig: Status, fromAddress: string | undefined): { trusted: boolean, label: string, who: string } {
  const who = certificateText(sig)
  if (sig.verified === false) return { trusted: false, label: '✕ signature invalid', who }
  const from = (fromAddress || '').trim().toLowerCase()
  if (sig.verified === true && from && sig.signerAddresses?.includes(from)) {
    if (!sig.revocationChecked || sig.notChecked?.includes('revocation') || (sig.revocationExpires !== undefined && sig.revocationExpires <= Date.now())) {
      return { trusted: false, label: NOT_VERIFIED.revocation_unknown, who }
    }
    return { trusted: true, label: '✓ signature verified', who: `Signed by ${from}. ${who}, trusted through ${sig.authority}. Checked against local revocation lists. The subject, date and recipients are unsigned.` }
  }
  return { trusted: false, label: NOT_VERIFIED[sig.verified === true ? 'address' : sig.reason || ''] || 'signed (not verified)', who }
}

export const imagesStayBlocked = (sig: MailMessage['pgp'], trusted: boolean) => sig?.kind === 'smime' && !!sig.encrypted && !trusted

export const NOT_SIGNED = 'not signed: the text may have been changed on the way'
export const isUnsigned = (sig: MailMessage['pgp']) => sig?.kind === 'smime' && !!sig.decrypted && !sig.signed

export function certificateChangeText(sig: MailMessage['pgp'], fromAddress: string | undefined): string {
  const before = sig?.certificateChanged
  if (!before) return ''
  return `Another certificate than before: Leoposta knew one for ${(fromAddress || 'this sender').toLowerCase()} issued by ${before.issuer} (valid until ${before.notAfter.slice(0, 10)}). This is normal after a renewal. If you did not expect it, ask the sender in another way before you send something secret.`
}

const CANNOT_OPEN: Record<string, string> = {
  smime_no_certificate: 'No S/MIME certificate is set up for this account. Import it in Settings → S/MIME to read this message.',
  smime_wrong_certificate: 'This message is encrypted for an S/MIME certificate that is not set up in Leoposta. If you have an older certificate, import it in Settings → S/MIME.',
  smime_decrypt_failed: 'This S/MIME message could not be decrypted: it is damaged, or was not made for your certificate.',
  smime_unsupported: 'This S/MIME message uses a format or algorithm Leoposta does not support.',
  smime_too_large: 'This S/MIME message is too large to be opened here.',
  smime_timeout: 'This S/MIME message took too long to open and was given up.',
  smime_busy: 'Too many S/MIME messages are being opened. Open this message again in a moment.'
}

export const cannotOpenText = (code: string | undefined) => CANNOT_OPEN[code || ''] || 'This S/MIME message is damaged and cannot be read.'
