import {
  davRequest, resolveDavBase, extractResponseSet, isCalendarResource, sameHref, joinDavPath
} from './dav.js'
import { trimEndChar } from './trim.js'

export const realDav = { request: davRequest, resolveBase: resolveDavBase }

const CALENDAR_PROPS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <c:calendar-timezone/>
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

export function lastSegment(href) {
  const seg = trimEndChar(String(href || ''), '/').split('/').pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

export async function listCalendars(acct, dav = realDav) {
  const basePath = (await dav.resolveBase(acct, 'calendar')).basePath
  const r = await dav.request('PROPFIND', basePath, CALENDAR_PROPS, null, acct)
  return extractResponseSet(r.body)
    .filter((e) => !sameHref(e.href, basePath))
    .filter((e) => e.resourcetype.length ? e.resourcetype.includes('calendar') : (e.displayname && isCalendarResource(e)))
    .map((e) => ({ ...e, displayname: e.displayname || lastSegment(e.href) }))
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
  const basePath = (await dav.resolveBase(acct, kind === 'calendar' ? 'calendar' : 'cards')).basePath
  const urlPath = joinDavPath(basePath, collection) + '/'
  const r = await dav.request('PROPFIND', urlPath, OBJECT_PROPS, null, acct, 1)
  const entries = extractResponseSet(r.body).filter((e) => !sameHref(e.href, urlPath) && !e.resourcetype.includes('collection'))
  return { urlPath, entries }
}
