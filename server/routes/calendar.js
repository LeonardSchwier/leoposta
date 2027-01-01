import { Router } from 'express'
import { isDavLocked, LockedPassword } from '../lib/credentialLocks.js'
import { resolveAccount, state, invalidateAccountDavCache } from '../lib/state.js'
import {
  davRequest, resolveDavBase, validCalendarRevision, extractResponseSet, extractDataBlocks, isCalendarResource, joinDavPath, calDavTimeRange,
  isDavConfigured, davErrorResponse, sameHref, DavNotConfiguredError, decodeXmlText
} from '../lib/dav.js'
import { expandForRange, boundToMs, splitIcsByUid, parseEvents, mergeCalendars, withEscapedUids, withStoredUids, hasReservedUid } from '../lib/ics.js'
import { TTL_LONG } from '../lib/davcache.js'
import { trimEndChar } from '../lib/trim.js'
import { importBody } from '../lib/importBody.js'
import { missingEntries, refuseExport } from '../lib/davExport.js'
import { listCalendars } from '../lib/davCollections.js'
import { davFromCopy } from '../lib/offline/davFallback.js'
import { completeCalendarDraft } from '../lib/offline/davDelivery.js'
import { copyCalendars, copyEvents, eventOverlay } from '../lib/offline/read.js'
import { queueSave, queueRemove, blocksMove, hasCalendarDraft, calendarUpdate, retryCalendarMove, CHANGED, UNVERIFIED } from '../lib/offline/davQueue.js'
import { supersedeMoves } from '../lib/offline/davOps.js'
import { offline } from '../lib/offline/index.js'
import { targetHrefs, atUidName } from '../lib/davNames.js'

const router = Router()

function davAccount(req) {
  const acct = resolveAccount(req)
  return acct && isDavConfigured(acct) ? acct : null
}

function fail(res, err, acct, what) {
  const r = davErrorResponse(err, acct, 'CalDAV')
  if (r.status >= 500) console.error(`CalDAV ${what} error:`, err && err.message)
  if (res.req.query.background === '1') return res.json({ failed: true })
  res.status(r.status).json({ error: r.error, code: r.code })
}

function eventPaths(basePath, calendar, uid, href) {
  return targetHrefs(joinDavPath(basePath, calendar), uid, '.ics', href)
}

function lastSegment(href) {
  const seg = trimEndChar(String(href || ''), '/').split('/').pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

async function asStored(acct, ics, path) {
  const escaped = withEscapedUids(ics)
  if (!path || !hasReservedUid(ics)) return escaped
  try {
    return withStoredUids(ics, (await davRequest('GET', path, null, null, acct)).body)
  } catch (err) {
    if (err.davStatus === 404) return escaped
    throw err
  }
}

function copyData(store, href) {
  const objects = store.collections('calendar').flatMap((c) => store.davObjects('calendar', c.href))
  return href ? objects.find((o) => sameHref(o.href, href))?.data : ''
}

async function forgetMoves(acct, from) {
  await offline.withCopy(acct, (store) => store.transaction(() => {
    for (const op of supersedeMoves(store, from)) store.completeOp(op.id)
  })).catch((err) => console.warn('CalDAV move bookkeeping failed:', err && err.message))
}

router.get('/calendar/calendars', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return res.json({ configured: false, calendars: [] })
  try {
    const calendars = await listCalendars(acct)
    res.json({ configured: true, calendars })
  } catch (err) {
    if (await davFromCopy(res, err, acct, copyCalendars)) return
    fail(res, err, acct, 'calendars')
  }
})

router.get('/calendar/events', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'events')
  try {
    const { calendar } = req.query
    if (!calendar || typeof calendar !== 'string') return res.status(400).json({ error: 'calendar param required' })
    const cacheKey = `events|${acct.id}|${calendar}|${req.query.start || ''}|${req.query.end || ''}`
    if (isDavLocked(acct)) throw new LockedPassword('DAV')
    const epoch = state.davCache.epoch()
    const overlay = await offline.withCopy(acct, (store) => eventOverlay(store, req.query))
    const cached = state.davCache.get(cacheKey)
    if (overlay) state.davCache.invalidate(cacheKey)
    if (cached) return res.json(overlay ? overlay(cached.events) : cached)
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    const timeRange = calDavTimeRange(req.query.start, req.query.end)
    const report = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        ${timeRange}
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`
    const urlPath = joinDavPath(basePath, calendar) + '/'
    const r = await davRequest('REPORT', urlPath, report, null, acct, 1)
    const rangeStart = boundToMs(req.query.start)
    const rangeEnd = boundToMs(req.query.end, true)
    const events = []
    for (const b of extractDataBlocks(r.body, 'calendar-data', true)) {
      const ics = decodeXmlText(b.body)
      for (const ev of expandForRange(ics, rangeStart, rangeEnd)) {
        events.push({ ...ev, uid: ev.uid || lastSegment(b.href).replace(/\.ics$/i, ''), etag: b.etag || '', href: b.href, calendar, ics })
      }
    }
    if (overlay) return res.json(overlay(events))
    const payload = { events }
    if (state.davCache.epoch() === epoch) state.davCache.set(cacheKey, payload, TTL_LONG)
    res.json(payload)
  } catch (err) {
    const { calendar, start, end } = req.query
    if (typeof calendar === 'string' && await davFromCopy(res, err, acct, (store) => copyEvents(store, { calendar, start, end }))) return
    fail(res, err, acct, 'events')
  }
})

function cacheAfterQueue(acct, write) {
  return (store, ...args) => {
    const result = write(store, ...args)
    if (result?.queued) invalidateAccountDavCache(acct.id)
    return result
  }
}

function finishDelivered(req, acct, source, save) {
  const identity = { ...source, draftRevision: req.body?.draftRevision }
  return completeCalendarDraft(identity, {
    withCopy: fn => offline.withCopy(acct, fn),
    active: () => davAccount(req) === acct && !isDavLocked(acct),
    read: (href, condition) => davRequest('GET', href, null, null, acct, undefined, condition)
  }, save)
}

router.put('/calendar/event', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'event PUT')
  try {
    if (isDavLocked(acct)) throw new LockedPassword('DAV')
    const { calendar, ics, href, moveSource } = req.body || {}
    if (!calendar || !ics || typeof ics !== 'string') return res.status(400).json({ error: 'calendar and ics required' })
    const parsed = parseEvents(ics)
    if (!parsed.length) return res.status(400).json({ error: 'ics has no VEVENT with a DTSTART' })
    const uid = req.body.uid || parsed[0].uid
    if (!uid) return res.status(400).json({ error: 'the event needs a UID' })
    const create = req.body.create === true
    const from = typeof req.body.from === 'string' && req.body.from.startsWith('/') ? req.body.from : ''
    const seen = req.body.etag
    if (href && !create && !validCalendarRevision(seen) && (seen || typeof req.body.draftRevision !== 'string')) return res.status(409).json({ error: UNVERIFIED })
    req.offlineQueue = cacheAfterQueue(acct, (store, target = href, delivered) => queueSave(store, {
      kind: 'calendar', collection: calendar, uid, href: target, create,
      data: create ? withEscapedUids(ics) : withStoredUids(ics, copyData(store, from || target)),
      seen: delivered && href ? delivered : seen, draftRevision: req.body.draftRevision, from: href ? '' : from,
      moveSource: delivered && !href ? { ...moveSource, etag: delivered } : moveSource
    }))
    if (!create && (href || from)) {
      let queued = await offline.withCopy(acct, (store) => calendarUpdate(store, href, req.offlineQueue, from, moveSource, req.body))
      if (!queued && req.body.draftRevision && parsed.every(event => event.uid === uid)) {
        const rename = href && !from && moveSource === undefined && seen === ''
        const relocate = !href && from && seen === undefined && moveSource?.etag === ''
        if (rename || relocate) {
          const source = rename ? { calendar, href, uid, seen } : { calendar: moveSource.calendar, href: from, uid, seen: '' }
          queued = await finishDelivered(req, acct, source, (store, etag) => req.offlineQueue(store, href, etag))
        }
      }
      if (!queued && href && !seen && typeof req.body.draftRevision === 'string') {
        queued = await offline.withCopy(acct, req.offlineQueue)
      }
      if (queued?.retry) {
        const { retry } = queued
        req.offlineQueue = null
        const original = await davRequest('GET', retry.href, null, null, acct, undefined, { 'If-Match': '"' + retry.etag + '"' }).catch(() => null)
        if (!original || davAccount(req) !== acct || isDavLocked(acct) || parsed.some((event) => event.uid !== uid)) {
          return res.status(409).json({ error: CHANGED })
        }
        queued = await offline.withCopy(acct, cacheAfterQueue(acct, (store) => {
          const data = withStoredUids(ics, copyData(store, href))
          return retryCalendarMove(store, retry, { collection: calendar, href, uid, data }, original.headers.etag)
        })) ?? { conflict: CHANGED }
      }
      if (queued) return queued.conflict ? res.status(409).json({ error: queued.conflict }) : res.json(queued)
    }
    if (from && !href && moveSource !== undefined && !validCalendarRevision(moveSource?.etag)) return res.status(409).json({ error: UNVERIFIED })
    if (href && !create && !validCalendarRevision(seen)) return res.status(409).json({ error: UNVERIFIED })
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    const condition = create || !href ? { 'If-None-Match': '*' } : { 'If-Match': '"' + seen + '"' }
    const r = await atUidName(eventPaths(basePath, calendar, uid, href), async (path) => davRequest('PUT', path, await asStored(acct, ics, create ? '' : from || path), 'text/calendar; charset=utf-8', acct, undefined, condition))
    invalidateAccountDavCache(acct.id)
    if (from && !href) await forgetMoves(acct, from)
    res.json({ success: true, uid, etag: r.headers.etag || '' })
  } catch (err) {
    if (err.davStatus === 412) {
      invalidateAccountDavCache(acct.id)
      return res.status(409).json({ error: req.body.create === true ? 'This event is already in your calendar.' : 'The event was changed elsewhere meanwhile. Open it again.' })
    }
    if (req.offlineQueue && await davFromCopy(res, err, acct, req.offlineQueue)) return
    fail(res, err, acct, 'event PUT')
  }
})

router.delete('/calendar/event', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'event DELETE')
  try {
    if (isDavLocked(acct)) throw new LockedPassword('DAV')
    const { calendar, uid, href } = req.query
    if (!calendar || (!uid && !href)) return res.status(400).json({ error: 'calendar and uid (or href) required' })
    const seen = req.query.etag ?? ''
    if (seen !== '' && !validCalendarRevision(seen)) return res.status(409).json({ error: UNVERIFIED })
    const moved = req.query.moved === '1'
    req.offlineQueue = cacheAfterQueue(acct, (store, delivered = seen) => queueRemove(store, {
      kind: 'calendar', collection: calendar, uid, href, moved, seen: delivered, draftRevision: req.body?.draftRevision
    }))
    let queued = typeof href === 'string' && await offline.withCopy(acct, (store) =>
      (!seen || hasCalendarDraft(store, href) || blocksMove(store, href, moved)) ? req.offlineQueue(store) : null)
    if (!moved && req.query.etag === '' && uid && queued?.conflict === UNVERIFIED && req.body?.draftRevision) {
      queued = await finishDelivered(req, acct, { calendar, href, uid, seen }, req.offlineQueue) ?? queued
    }
    if (queued) return queued.conflict ? res.status(409).json({ error: queued.conflict }) : res.json(queued)
    if (!seen) return res.status(409).json({ error: UNVERIFIED })
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    await atUidName(eventPaths(basePath, calendar, uid, href), (path) => davRequest('DELETE', path, null, null, acct, undefined, { 'If-Match': '"' + seen + '"' }))
    invalidateAccountDavCache(acct.id)
    res.json({ success: true })
  } catch (err) {
    if ([404, 410, 412].includes(err.davStatus)) {
      invalidateAccountDavCache(acct.id)
      return res.status(409).json({ error: CHANGED })
    }
    if (req.offlineQueue && await davFromCopy(res, err, acct, req.offlineQueue)) return
    fail(res, err, acct, 'event DELETE')
  }
})

router.get('/calendar/export', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'export')
  try {
    const { calendar } = req.query
    if (!calendar || typeof calendar !== 'string') return res.status(400).json({ error: 'calendar param required' })
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    const report = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"/></c:filter>
</c:calendar-query>`
    const urlPath = joinDavPath(basePath, calendar) + '/'
    const listing = await davRequest('PROPFIND', urlPath, '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>', null, acct, 1)
    const listed = extractResponseSet(listing.body).filter((e) => !sameHref(e.href, urlPath) && !e.resourcetype.includes('collection')).map((e) => e.href)
    const r = await davRequest('REPORT', urlPath, report, null, acct, 1)
    const blocks = extractDataBlocks(r.body, 'calendar-data')
    if (refuseExport(res, missingEntries(listed, blocks).length, blocks.length, 'calendar')) return
    res.type('text/calendar').send(mergeCalendars(blocks.map((b) => decodeXmlText(b.body))))
  } catch (err) {
    fail(res, err, acct, 'export')
  }
})

router.post('/calendar/import', importBody, async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'import')
  try {
    const { calendar, ics } = req.body || {}
    if (!calendar || !ics || typeof ics !== 'string') return res.status(400).json({ error: 'calendar and ics required' })
    const objects = splitIcsByUid(ics)
    if (!objects.length) return res.status(400).json({ error: 'No VEVENT found in ICS' })
    const basePath = (await resolveDavBase(acct, 'calendar')).basePath
    let imported = 0
    const failed = []
    for (const o of objects) {
      try {
        await atUidName(eventPaths(basePath, calendar, o.uid), async (path) => davRequest('PUT', path, await asStored(acct, o.ics, path), 'text/calendar; charset=utf-8', acct))
        imported++
      } catch (e) {
        if (davErrorResponse(e, acct).code === 'dav_unreachable') throw e
        failed.push({ uid: o.uid, error: String(e.message).slice(0, 200) })
      }
    }
    invalidateAccountDavCache(acct.id)
    if (!imported && failed.length) {
      return res.status(502).json({ error: `The server rejected all ${failed.length} event(s): ${failed[0].error}`, imported, total: objects.length, failed })
    }
    res.json({ success: true, imported, total: objects.length, failed })
  } catch (err) {
    fail(res, err, acct, 'import')
  }
})

export default router
