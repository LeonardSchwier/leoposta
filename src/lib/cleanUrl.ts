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

const MAX_TEXT = 5000
const MAX_WORD = 300
const WRAPPERS = '()[]{}<>«»„“”‘’"\''
const PUNCTUATION = '.,;:!?'
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const FILE_NAME = /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|txt|csv|zip|gz|jpe?g|png|gif|svg|webp|mp[34]|mov|html?|php|aspx?|js|ts|exe|json|xml|md)$/i

function trimWord(word: string): string {
  let start = 0
  let end = word.length
  while (start < end && WRAPPERS.includes(word[start])) start++
  while (end > start && (WRAPPERS.includes(word[end - 1]) || PUNCTUATION.includes(word[end - 1]))) end--
  return word.slice(start, end)
}

function looksLikeAddress(word: string): boolean {
  if (SCHEME.test(word)) return true
  if (word.includes('@')) return false
  const host = word.split(/[/?#]/, 1)[0]
  return host.length < word.length || /^www\./i.test(host) || !FILE_NAME.test(host)
}

function domainOf(word: string): string | null {
  let url: URL
  try { url = new URL(SCHEME.test(word) ? word : `https://${word}`) } catch { return null }
  return /\.[a-z]{2,}$/i.test(url.hostname) ? registrableDomain(url.hostname) : null
}

function shownDomain(text: string): string | null {
  const words = text.slice(0, MAX_TEXT).split(/\s+/).filter(Boolean)
  for (const raw of words) {
    const word = trimWord(raw)
    if (!word || word.length > MAX_WORD || (words.length > 1 && !looksLikeAddress(word))) continue
    const domain = domainOf(word)
    if (domain) return domain
  }
  return null
}

const GOOGLE_HOST = /^(?:www\.)?google\.(?:com|de|at|ch|fr|it|es|nl|be|pl|pt|se|no|dk|fi|ie|cz|sk|hu|ro|gr|bg|hr|lu|ca|co\.(?:uk|jp|in|nz|za|kr|id|il|th)|com\.(?:au|br|mx|ar|tr|hk|sg|tw|co|ua|pe|ph|my|vn|eg|pk|sa))$/

export function isWebUrl(href: string): boolean {
  try { return ['http:', 'https:'].includes(new URL(href).protocol) } catch { return false }
}

function redirectTarget(url: URL): string | null {
  const host = url.hostname.toLowerCase()
  let raw: string | null = null
  if (GOOGLE_HOST.test(host) && url.pathname === '/url') raw = url.searchParams.get('q') || url.searchParams.get('url')
  else if (host.endsWith('.safelinks.protection.outlook.com')) raw = url.searchParams.get('url')
  if (!raw || !isWebUrl(raw)) return null
  return cleanUrl(new URL(raw).toString())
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
  const finalUrl = redirectTarget(url)
  const destination = finalUrl ? new URL(finalUrl) : url
  const host = destination.hostname
  const unicodeHost = hostToUnicode(host)
  const domain = registrableDomain(host)
  const warnings: LinkWarning[] = []
  const shown = shownDomain(text)
  if (shown && shown !== domain) warnings.push('mismatch')
  if (unicodeHost !== host || /[^\x00-\x7f]/.test(host)) warnings.push('idn')
  if (IPV4.test(host) || host.startsWith('[')) warnings.push('ip')
  if (destination.username || destination.password) warnings.push('userinfo')
  if (destination.protocol === 'http:') warnings.push('http')
  return { url: cleaned, host, unicodeHost, domain, finalUrl, warnings }
}
