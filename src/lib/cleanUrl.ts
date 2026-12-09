import { hostToUnicode } from './punycode'

const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'mc_cid', 'mc_eid', '_hsenc', '_hsmi',
  'mkt_tok', 'igshid', 'oly_anon_id', 'oly_enc_id', 'vero_id', 'wickedid', 's_cid', 'ref_src',
])
const TWO_LEVEL = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au', 'co.nz', 'co.jp', 'co.at', 'or.at', 'com.br', 'co.za', 'com.mx', 'com.tr', 'co.in', 'co.kr'])

export function cleanUrl(href: string): string {
  let url: URL
  try { url = new URL(href) } catch { return href }
  const keep = [...url.searchParams].filter(([k]) => !k.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(k.toLowerCase()))
  if (keep.length === [...url.searchParams].length) return href
  url.search = new URLSearchParams(keep).toString()
  return url.toString()
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/

export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (IPV4.test(h) || h.includes(':')) return h
  const labels = h.split('.')
  if (labels.length <= 2) return h
  const lastTwo = labels.slice(-2).join('.')
  return TWO_LEVEL.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo
}

function shownDomain(text: string): string | null {
  const t = text.trim()
  if (t.length > 300 || /\s/.test(t)) return null
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`
  let url: URL
  try { url = new URL(candidate) } catch { return null }
  return /\.[a-z]{2,}$/i.test(url.hostname) ? registrableDomain(url.hostname) : null
}

function redirectTarget(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  let raw: string | null = null
  if (/(?:^|\.)google\.[a-z.]+$/.test(host) && url.pathname === '/url') raw = url.searchParams.get('q') || url.searchParams.get('url')
  else if (host.endsWith('.safelinks.protection.outlook.com')) raw = url.searchParams.get('url')
  if (!raw) return null
  try { return cleanUrl(new URL(raw).toString()) } catch { return null }
}

export type LinkWarning = 'mismatch' | 'idn' | 'ip' | 'userinfo' | 'http'

export interface LinkAnalysis {
  url: string
  host: string
  unicodeHost: string
  domain: string
  finalUrl: string | null
  warnings: LinkWarning[]
}

export function analyzeLink(href: string, text: string): LinkAnalysis {
  const cleaned = cleanUrl(href)
  let url: URL
  try { url = new URL(cleaned) } catch {
    return { url: cleaned, host: '', unicodeHost: '', domain: '', finalUrl: null, warnings: [] }
  }
  const host = url.hostname
  const unicodeHost = hostToUnicode(host)
  const domain = registrableDomain(host)
  const warnings: LinkWarning[] = []
  const shown = shownDomain(text)
  if (shown && shown !== domain) warnings.push('mismatch')
  if (unicodeHost !== host || /[^\x00-\x7f]/.test(host)) warnings.push('idn')
  if (IPV4.test(host) || host.startsWith('[')) warnings.push('ip')
  if (url.username || url.password) warnings.push('userinfo')
  if (url.protocol === 'http:') warnings.push('http')
  return { url: cleaned, host, unicodeHost, domain, finalUrl: redirectTarget(url), warnings }
}
