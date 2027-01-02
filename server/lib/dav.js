import https from 'node:https'
import http from 'node:http'
import { isDavLocked, LockedPassword } from './credentialLocks.js'
import { trimEndChar, trimStartChar } from './trim.js'

export const DAV_READ_TIMEOUT_MS = Number(process.env.DAV_TIMEOUT_READ_MS) || 120_000
export const DAV_WRITE_TIMEOUT_MS = Number(process.env.DAV_TIMEOUT_WRITE_MS) || 30_000

const READ_METHODS = new Set(['GET', 'PROPFIND', 'REPORT', 'OPTIONS'])

export function timeoutForMethod(method) {
  return READ_METHODS.has(String(method || '').toUpperCase()) ? DAV_READ_TIMEOUT_MS : DAV_WRITE_TIMEOUT_MS
}

export class DavNotConfiguredError extends Error {
  constructor() {
    super('CalDAV/CardDAV is not configured for this account. Add a CalDAV/CardDAV URL in Settings.')
    this.code = 'dav_not_configured'
  }
}

export function resolveDavTarget(acct) {
  const a = acct || {}
  if (!a.davUrl || typeof a.davUrl !== 'string') return null
  let u
  try { u = new URL(a.davUrl.trim()) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const tls = u.protocol === 'https:'
  const port = u.port ? parseInt(u.port, 10) : (tls ? 443 : 80)
  return {
    hostname: u.hostname,
    port,
    tls,
    basePath: u.pathname || '/',
    user: a.davUser || a.imapUser || a.email || '',
    pass: a.davPass || a.imapPass || ''
  }
}

export function isDavConfigured(acct) {
  return resolveDavTarget(acct) !== null
}

const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EPIPE'])

export function davErrorResponse(err, acct, kind = 'DAV') {
  if (err instanceof LockedPassword) return { status: 423, error: err.message, code: 'dav_unreachable' }
  if (err instanceof DavNotConfiguredError) return { status: 409, error: err.message, code: err.code }
  const t = resolveDavTarget(acct)
  const where = t ? `${t.hostname}:${t.port}` : 'the server'
  if (err && (UNREACHABLE_CODES.has(err.code) || /times out after/.test(String(err.message)))) {
    return { status: 502, error: `Cannot reach the ${kind} server ${where} (${err.code || 'timeout'}). Check the CalDAV/CardDAV URL in Settings and your connection.`, code: 'dav_unreachable' }
  }
  if (err && (err.davStatus === 401 || err.davStatus === 403)) {
    return { status: 502, error: `The ${kind} server ${where} rejected the login (HTTP ${err.davStatus}). Check the CalDAV/CardDAV user and password in Settings.`, code: 'dav_auth' }
  }
  if (err && err.davStatus) {
    return { status: 502, error: String(err.message), code: 'dav_error' }
  }
  return { status: 500, error: String((err && err.message) || err), code: 'dav_error' }
}

export function davRequest(method, urlPath, body, contentType, acct, depth, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const t = resolveDavTarget(acct)
    if (!t) return reject(new DavNotConfiguredError())
    if (isDavLocked(acct)) return reject(new LockedPassword('DAV'))
    const token = Buffer.from(`${t.user}:${t.pass}`).toString('base64')
    const opts = {
      hostname: t.hostname,
      port: t.port,
      path: urlPath,
      method,
      headers: {
        'Authorization': `Basic ${token}`,
        'Content-Type': contentType || 'application/xml; charset="utf-8"',
        'Depth': depth == null ? '1' : String(depth)
      }
    }
    if (contentType === 'text/xml') opts.headers['Content-Type'] = contentType
    Object.assign(opts.headers, extraHeaders)
    const payload = body ? Buffer.from(body, 'utf8') : null
    opts.headers['Content-Length'] = String(payload ? payload.length : 0)
    const lib = t.tls ? https : http
    const timeoutMs = timeoutForMethod(method)
    const req = lib.request(opts, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const data = Buffer.concat(chunks).toString('utf-8')
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, body: data, headers: res.headers })
        } else {
          const e = new Error(`DAV ${method} ${urlPath} → ${res.statusCode}: ${data.slice(0, 300)}`)
          e.davStatus = res.statusCode
          reject(e)
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`DAV ${method} times out after ${Math.round(timeoutMs / 1000)}s`))
    })
    req.end(payload || undefined)
  })
}

export function xmlParseNodes(xml, parentTag, childTag) {
  const results = []
  const re = new RegExp(`<${parentTag}[\\s>][\\s\\S]*?<${childTag}[^>]*>([\\s\\S]*?)</${childTag}>`, 'g')
  let m
  while ((m = re.exec(xml)) !== null) results.push(m[1].trim())
  if (results.length) return results
  const re2 = new RegExp(`<${parentTag}[^>]*>([\\s\\S]*?)</${parentTag}>`, 'g')
  while ((m = re2.exec(xml)) !== null) {
    const inner = m[1]
    const cm = inner.match(new RegExp(`<${childTag}[^>]*>([\\s\\S]*?)</${childTag}>`))
    if (cm) results.push(cm[1].trim())
  }
  return results
}

const homeSetCache = new Map()
const HOME_SET_TTL = 10 * 60 * 1000

export async function resolveDavBase(account, kind) {
  const t = resolveDavTarget(account)
  if (!t) throw new DavNotConfiguredError()
  if (t.basePath && t.basePath !== '/') return { ...t, basePath: t.basePath }
  const key = `${t.tls ? 'https' : 'http'}://${t.hostname}:${t.port}|${t.user}|${kind}`
  const cached = homeSetCache.get(key)
  if (cached && Date.now() - cached.ts < HOME_SET_TTL) return { ...t, basePath: cached.href }

  const p1Xml = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`
  const p1 = await davRequest('PROPFIND', '/', p1Xml, null, account, 0)
  const pm = p1.body.match(/<(?:\w+:)?current-user-principal[^>]*(?<!\/)>\s*<(?:\w+:)?href[^>]*>\s*([^<\s]+?)\s*</i)
  if (!pm) throw new Error(`DAV discovery: no current-user-principal from ${t.hostname}:${t.port}`)
  const principal = hrefPath(pm[1])

  const homeProp = kind === 'calendar' ? 'calendar-home-set' : 'addressbook-home-set'
  const nsPrefix = kind === 'calendar' ? 'c' : 'crd'
  const p2Xml = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:crd="urn:ietf:params:xml:ns:carddav">
<d:prop><${nsPrefix}:${homeProp}/></d:prop>
</d:propfind>`
  const p2 = await davRequest('PROPFIND', principal, p2Xml, null, account, 0)
  const homeRe = new RegExp(`<(?:\\w+:)?(${kind === 'calendar' ? homeProp : 'address-?book-home-set'})[^>]*(?<!/)>\\s*<(?:\\w+:)?href[^>]*>\\s*([^<\\s]+?)\\s*<`, 'i')
  let hm = p2.body.match(homeRe)
  if (!hm) {
    const candidates = kind === 'calendar'
      ? ['/caldav/', '/calendars/', '/dav/calendars/']
      : ['/carddav/', '/addressbook/', '/dav/addressbook/']
    const probeXml = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>`
    for (const path of candidates) {
      try {
        const probe = await davRequest('PROPFIND', path, probeXml, null, account)
        const isDav = kind === 'calendar'
          ? /caldav|cal:calendar|calendar-home|addressbook/i.test(probe.body)
          : /carddav|crd:address|address-book/i.test(probe.body)
        if (isDav) { hm = ['', path]; break }
      } catch { }
    }
  }
  if (!hm) throw new Error(`DAV discovery: no ${homeProp} on principal ${principal}`)
  const href = hrefPath(hm[2] ?? hm[1])
  homeSetCache.set(key, { href, ts: Date.now() })
  return { ...t, basePath: href }
}

export function clearDavBaseCache() { homeSetCache.clear() }

export function hrefPath(href) {
  const h = String(href || '').trim()
  if (/^https?:\/\//i.test(h)) {
    try { return new URL(h).pathname } catch { return h }
  }
  return h
}

export function hrefKey(href) {
  let p = hrefPath(href)
  try { p = decodeURIComponent(p) } catch {}
  return trimEndChar(p, '/')
}

export function sameHref(a, b) {
  return hrefKey(a) === hrefKey(b)
}

export function joinDavPath(basePath, sub) {
  basePath = typeof basePath === 'string' ? basePath : ''
  sub = typeof sub === 'string' ? sub : ''
  if (sub.startsWith('/')) return trimEndChar(sub, '/')
  const base = trimEndChar(basePath, '/')
  const s = trimEndChar(trimStartChar(sub, '/'), '/')
  return s ? base + '/' + s : base
}

const cleanEtag = (raw) => decodeXmlText(raw.trim()).replace(/^W\//, '').replace(/"/g, '')

export const validCalendarRevision = (value) => typeof value === 'string' && value !== '*' && /^[!#-~]+$/.test(value)

export function strongCalendarTag(raw) {
  const value = typeof raw === 'string' && /^"([^"]+)"$/.exec(raw)?.[1]
  return validCalendarRevision(value) ? value : ''
}

export function extractDataBlocks(xml, dataTag, strongOnly = false) {
  const results = []
  const respRe = /<(\w+:)?response[^>]*>([\s\S]*?)<\/\1response>/gi
  const dataRe = new RegExp(`<((?:\\w+:)?${dataTag})[^>]*>([\\s\\S]*?)<\\/\\1>`, 'i')
  const etagRe = /<((?:\w+:)?(?:get)?etag)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/i
  const hrefRe = /<(\w+:)?href[^>]*>([\s\S]*?)<\/\1href>/i
  let m
  while ((m = respRe.exec(xml)) !== null) {
    const inner = m[2]
    const hrefM = inner.match(hrefRe)
    const dataM = inner.match(dataRe)
    const etagM = inner.match(etagRe)
    const href = hrefM ? hrefM[2].trim() : ''
    const body = dataM ? dataM[2].trim() : ''
    if (!href || !body) continue
    const raw = etagM?.[2] || ''
    const unique = etagM && !etagRe.test(inner.slice(etagM.index + etagM[0].length))
    const etag = strongOnly ? (unique ? strongCalendarTag(decodeXmlText(raw.trim())) : '') : cleanEtag(raw)
    results.push({ href, body, etag })
  }
  return results
}

export function extractAddressData(xml) {
  return extractDataBlocks(xml, 'address-data').map(({ href, body, etag }) => ({ href, vcf: body, etag }))
}

export function toDavTime(s, endOfDay = false) {
  if (typeof s !== 'string' || !s) return ''
  if (/^\d{8}T\d{6}Z$/.test(s)) return s
  const m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/)
  if (m2) return `${m2[1]}${m2[2]}${m2[3]}T${m2[4]}${m2[5]}${m2[6]}Z`
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}${m[2]}${m[3]}T${endOfDay ? '235959' : '000000'}Z`
  return ''
}

export function calDavTimeRange(start, end) {
  const startDav = toDavTime(start)
  const endDav = toDavTime(end, true)
  if (!startDav && !endDav) return ''
  return `<c:time-range${startDav ? ` start="${startDav}"` : ''}${endDav ? ` end="${endDav}"` : ''}/>`
}

export async function multigetWithRetry(urlPath, allHrefs, fetchBatch, acct, { maxBatch = 500, minBatch = 50, concurrency = 1 } = {}) {
  if (allHrefs.length > maxBatch) {
    const chunks = []
    for (let i = 0; i < allHrefs.length; i += maxBatch) chunks.push(allHrefs.slice(i, i + maxBatch))
    const results = new Array(chunks.length)
    let next = 0
    const worker = async () => {
      while (next < chunks.length) {
        const i = next++
        results[i] = await multigetWithRetry(urlPath, chunks[i], fetchBatch, acct, { maxBatch, minBatch })
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, chunks.length)) }, worker))
    return results.flat()
  }
  try {
    return await fetchBatch(allHrefs)
  } catch (err) {
    if (/times out after \d+s/i.test(String((err && err.message) || '')) && allHrefs.length > minBatch) {
      const half = Math.ceil(allHrefs.length / 2)
      const front = await multigetWithRetry(urlPath, allHrefs.slice(0, half), fetchBatch, acct, { maxBatch, minBatch })
      const back = await multigetWithRetry(urlPath, allHrefs.slice(half), fetchBatch, acct, { maxBatch, minBatch })
      return [...front, ...back]
    }
    throw err
  }
}

export function extractResponseSet(xml) {
  const responses = []
  const tagRe = (name) => new RegExp(
    `<(${name})[^>]*>([\\s\\S]*?)</${name}>|(\\w+:)(${name})[^>]*>([\\s\\S]*?)</\\3${name}>`
  )
  const innerOf = (m) => (m[2] ?? m[5] ?? '').trim()
  const respRe = new RegExp(tagRe('response').source, 'g')
  const RES_TYPES_RE = /<(\w+:)?([\w\-]+)\s*\//
  const RT_RE = new RegExp(tagRe('resourcetype').source)
  let m
  while ((m = respRe.exec(xml)) !== null) {
    const inner = innerOf(m)
    const hrefM = inner.match(tagRe('href'))
    const nameM = inner.match(tagRe('displayname'))
    const etagM = inner.match(tagRe('getetag')) || inner.match(tagRe('etag'))
    const href = hrefM ? innerOf(hrefM) : ''
    const displayname = nameM ? decodeXmlText(innerOf(nameM)).trim() : ''
    const etag = etagM ? cleanEtag(innerOf(etagM)) : ''
    const resourcetype = []
    const rtM = inner.match(RT_RE)
    if (rtM) {
      const rtInner = innerOf(rtM)
      for (const m2 of rtInner.matchAll(new RegExp(RES_TYPES_RE.source, 'g'))) {
        resourcetype.push(m2[2])
      }
    }
    if (href) responses.push({ href, displayname, etag, resourcetype })
  }
  return responses
}

export function isCalendarResource(entry) {
  const rt = (entry && Array.isArray(entry.resourcetype)) ? entry.resourcetype : []
  return rt.length === 0 || rt.includes('calendar')
}

const NAMED_ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }
const ENTITY = /&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g
function fromCode(code) {
  const valid = code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
  return valid ? String.fromCodePoint(code) : '\ufffd'
}

function decodeEntities(s) {
  return s.replace(ENTITY, (_, hex, dec, name) => (name ? NAMED_ENTITIES[name] : fromCode(hex ? parseInt(hex, 16) : Number(dec))))
}

export function decodeXmlText(s) {
  const text = String(s || '')
  let out = ''
  let at = 0
  for (;;) {
    const open = text.indexOf('<![CDATA[', at)
    const close = open < 0 ? -1 : text.indexOf(']]>', open + 9)
    if (close < 0) return out + decodeEntities(text.slice(at))
    out += decodeEntities(text.slice(at, open)) + text.slice(open + 9, close)
    at = close + 3
  }
}
