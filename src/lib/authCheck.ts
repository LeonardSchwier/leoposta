import { registrableDomain } from './cleanUrl'

export interface AuthInfo {
  authservId: string
  receivedBy: string
  spf: string
  dkim: { result: string, domain: string }[]
  dmarc: string
}

export interface AuthVerdict {
  status: 'verified' | 'failed' | null
  reason: 'dmarc' | 'dkim' | 'spf' | null
}

const NONE: AuthVerdict = { status: null, reason: null }

function domainOf(address: string): string {
  const at = address.lastIndexOf('@')
  return at > 0 ? registrableDomain(address.slice(at + 1)) : ''
}

function trusted(auth: AuthInfo): boolean {
  if (!auth.authservId || !auth.receivedBy) return false
  return registrableDomain(auth.authservId) === registrableDomain(auth.receivedBy)
}

export function authVerdict(auth: AuthInfo | null | undefined, fromAddress: string): AuthVerdict {
  if (!auth) return NONE
  if (auth.dmarc === 'fail') return { status: 'failed', reason: 'dmarc' }
  if (auth.dmarc === 'pass') return trusted(auth) ? { status: 'verified', reason: 'dmarc' } : NONE
  const from = domainOf(fromAddress)
  const anyPass = auth.dkim.some((d) => d.result === 'pass')
  const alignedPass = !!from && auth.dkim.some((d) => d.result === 'pass' && !!d.domain && registrableDomain(d.domain) === from)
  if (alignedPass) return trusted(auth) ? { status: 'verified', reason: 'dkim' } : NONE
  if ((auth.spf === 'fail' || auth.spf === 'softfail') && !anyPass) return { status: 'failed', reason: 'spf' }
  return NONE
}

export function senderCheck(m: { from?: string, fromAddress?: string, auth?: Parameters<typeof authVerdict>[0] }): { verified: string, warnings: string[] } {
  const address = m.fromAddress || ''
  const verdict = authVerdict(m.auth, address)
  const spoof = m.from ? displayNameSpoof(m.from, address) : null
  const warnings: string[] = []
  if (verdict.status === 'failed') warnings.push(`The sender could not be verified (${verdict.reason === 'dmarc' ? 'DMARC' : 'SPF'} failed). This mail may not be from ${address || 'the address shown'}.`)
  if (spoof) warnings.push(`The name shows ${spoof}, but this mail comes from ${address}.`)
  return { verified: verdict.status === 'verified' ? `Verified sender (${verdict.reason === 'dkim' ? 'DKIM' : 'DMARC'})` : '', warnings }
}

const SEPARATORS = ' \t\r\n<>"\'(),;[]'

function looksLikeAddress(word: string): boolean {
  const at = word.indexOf('@')
  if (at <= 0 || at !== word.lastIndexOf('@')) return false
  const domain = word.slice(at + 1)
  const dot = domain.indexOf('.')
  return dot > 0 && dot < domain.length - 1
}

export function displayNameSpoof(name: string, address: string): string | null {
  const real = address.trim().toLowerCase()
  let word = ''
  for (let i = 0; i <= name.length; i++) {
    const c = i < name.length ? name[i] : ' '
    if (!SEPARATORS.includes(c)) { word += c; continue }
    if (word && looksLikeAddress(word) && word.toLowerCase() !== real) return word
    word = ''
  }
  return null
}
