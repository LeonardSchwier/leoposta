import {
  davRequest, resolveDavBase, extractResponseSet, isCalendarResource, sameHref, joinDavPath, hrefPath, strongCalendarTag, decodeXmlText
} from './dav.js'
import { trimEndChar } from './trim.js'

export const realDav = { request: davRequest, resolveBase: resolveDavBase }

const CALENDAR_PROPS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <c:calendar-timezone/>
    <c:supported-calendar-component-set/>
  </d:prop>
</d:propfind>`

const BOOK_PROPS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:crd="urn:ietf:params:xml:ns:carddav">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
  </d:prop>
</d:propfind>`

const OBJECT_PROPS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <d:getcontenttype/>
    <d:resourcetype/>
  </d:prop>
</d:propfind>`

export function extractEtags(xml, strongOnly = false) {
  const out = new Map()
  const responses = String(xml).matchAll(/<(?:\w+:)?response[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/gi)
  for (const m of responses) {
    const href = /<(?:\w+:)?href[^>]*>([\s\S]*?)<\/(?:\w+:)?href>/i.exec(m[1])
    const etag = /<(?:\w+:)?getetag[^>]*>([\s\S]*?)<\/(?:\w+:)?getetag>/i.exec(m[1])
    if (href && etag) out.set(href[1].trim(), strongOnly ? strongCalendarTag(decodeXmlText(etag[1].trim())) : etag[1].trim().replace(/^W\//, '').replace(/"/g, ''))
  }
  return out
}

const TODO_ETAGS = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VTODO"/></c:comp-filter></c:filter>
</c:calendar-query>`

export function extractComponents(xml) {
  const out = new Map()
  const responses = String(xml).matchAll(/<(?:\w+:)?response[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/gi)
  for (const m of responses) {
    const href = /<(?:\w+:)?href[^>]*>([\s\S]*?)<\/(?:\w+:)?href>/i.exec(m[1])
    const names = new Set()
    for (const comp of m[1].matchAll(/<(?:\w+:)?comp\s[^<>]*>/gi)) {
      const name = /name=["'](\w+)/i.exec(comp[0])
      if (name) names.add(name[1].toUpperCase())
    }
    if (href && names.size) out.set(href[1].trim(), names)
  }
  return out
}

export function lastSegment(href) {
  const seg = trimEndChar(String(href || ''), '/').split('/').pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

export async function calDavCollections(acct, dav = realDav) {
  const basePath = (await dav.resolveBase(acct, 'calendar')).basePath
  const r = await dav.request('PROPFIND', basePath, CALENDAR_PROPS, null, acct)
  const components = extractComponents(r.body)
  return extractResponseSet(r.body)
    .filter((e) => !sameHref(e.href, basePath))
    .filter((e) => e.resourcetype.length ? e.resourcetype.includes('calendar') : (e.displayname && isCalendarResource(e)))
    .map((e) => ({ entry: { ...e, displayname: e.displayname || lastSegment(e.href) }, components: components.get(e.href) }))
}

export const eventCalendars = (found) => found.filter((c) => !c.components || c.components.has('VEVENT')).map((c) => c.entry)

export const taskLists = (found) => found.filter((c) => c.components?.has('VTODO')).map(({ entry }) => ({ ...entry, href: hrefPath(entry.href) }))

export async function listCalendars(acct, dav = realDav) {
  return eventCalendars(await calDavCollections(acct, dav))
}

export async function listTaskLists(acct, dav = realDav) {
  return taskLists(await calDavCollections(acct, dav))
}

export async function listAddressBooks(acct, dav = realDav) {
  const basePath = (await dav.resolveBase(acct, 'cards')).basePath
  const r = await dav.request('PROPFIND', basePath, BOOK_PROPS, null, acct)
  return extractResponseSet(r.body)
    .filter((e) => !sameHref(e.href, basePath))
    .filter((e) => e.resourcetype.includes('addressbook') || (e.resourcetype.length === 0 && e.displayname))
    .map((e) => ({ ...e, displayname: e.displayname || lastSegment(e.href) }))
}

export async function listObjects(acct, kind, collection, dav = realDav) {
  const basePath = (await dav.resolveBase(acct, kind === 'card' ? 'cards' : 'calendar')).basePath
  const urlPath = joinDavPath(basePath, collection) + '/'
  const r = kind === 'task'
    ? await dav.request('REPORT', urlPath, TODO_ETAGS, null, acct, 1)
    : await dav.request('PROPFIND', urlPath, OBJECT_PROPS, null, acct, 1)
  const etags = extractEtags(r.body, kind === 'calendar')
  const entries = extractResponseSet(r.body)
    .filter((e) => !sameHref(e.href, urlPath) && !e.resourcetype.includes('collection'))
    .map((e) => ({ ...e, href: kind === 'task' ? hrefPath(e.href) : e.href, etag: etags.get(e.href) || (kind === 'calendar' ? '' : e.etag) }))
  return { urlPath, entries }
}
