import { decodeXmlText, extractAddressData, extractDataBlocks, multigetWithRetry, sameHref, hrefKey, hrefPath } from '../dav.js'
import { calDavCollections, eventCalendars, taskLists, listAddressBooks, listObjects, realDav } from '../davCollections.js'
import { davErrorResponse } from '../dav.js'

export const listedKey = (kind) => `dav-listed-${kind}`

const UID = /^UID[^:\r\n]*:(.+)$/im

const KINDS = {
  calendar: {
    pick: eventCalendars,
    report: (hrefs) => `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
${hrefs.join('')}
</c:calendar-multiget>`,
    parse: (xml, strongOnly = false) => extractDataBlocks(xml, 'calendar-data', strongOnly).map((b) => ({ href: b.href, etag: b.etag, data: decodeXmlText(b.body) })),
    batch: { maxBatch: 200, minBatch: 25, concurrency: 4 },
  },
  task: {
    pick: taskLists,
    report: (hrefs) => KINDS.calendar.report(hrefs),
    parse: (xml) => KINDS.calendar.parse(xml).map((o) => ({ ...o, href: hrefPath(o.href) })),
    batch: { maxBatch: 200, minBatch: 25, concurrency: 4 },
  },
  card: {
    list: listAddressBooks,
    report: (hrefs) => `<?xml version="1.0" encoding="utf-8"?>
<c:addressbook-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">
  <d:prop><d:getetag/><c:address-data content-type="text/vcard"/></d:prop>
${hrefs.join('')}
</c:addressbook-multiget>`,
    parse: (xml) => extractAddressData(xml).map((b) => ({ href: b.href, etag: b.etag, data: decodeXmlText(b.vcf) })),
    batch: { maxBatch: 100, minBatch: 25, concurrency: 4 },
  },
}

function unsentHrefs(store) {
  const waiting = store.pending().filter((op) => op.kind === 'dav-put' || op.kind === 'dav-delete')
  const kept = store.failedOps().filter((op) => op.kind === 'dav-put' && op.payload.unsaved)
  return new Set([...waiting, ...kept].map((op) => hrefKey(op.payload.href)))
}

async function syncCollection({ acct, store, dav, kind, collection }) {
  const spec = KINDS[kind]
  const { urlPath, entries } = await listObjects(acct, kind, collection, dav)
  const unsent = unsentHrefs(store)
  const known = store.objectEtags(kind, collection, kind === 'calendar')
  const stored = [...known].map(([href, etag]) => ({ href, etag })).filter((s) => !unsent.has(hrefKey(s.href)))
  const changed = entries.filter((e) => {
    if (unsent.has(hrefKey(e.href))) return false
    const have = stored.find((s) => sameHref(s.href, e.href))
    return !have || have.etag !== e.etag
  })
  const gone = stored.filter((s) => !entries.some((e) => sameHref(e.href, s.href))).map((s) => s.href)
  if (changed.length) {
    const fetchBatch = async (hrefs) => spec.parse((await dav.request('REPORT', urlPath, spec.report(hrefs), null, acct, 1)).body, kind === 'calendar')
    const fetched = await multigetWithRetry(urlPath, changed.map((e) => `<d:href>${e.href}</d:href>`), fetchBatch, acct, spec.batch)
    const etagOf = (href) => changed.find((e) => sameHref(e.href, href))?.etag || ''
    store.upsertObjects(kind, collection, fetched.map((o) => ({
      ...o,
      etag: kind === 'calendar' ? o.etag : etagOf(o.href) || o.etag,
      verified: kind === 'calendar' && !!o.etag,
      uid: (UID.exec(o.data) || [])[1]?.trim() || '',
    })))
    const replaced = fetched.map((o) => o.href)
    gone.push(...stored.filter((s) => replaced.some((h) => sameHref(h, s.href)) && !replaced.includes(s.href)).map((s) => s.href))
  }
  if (gone.length) store.removeObjects(kind, gone)
}

export async function syncDav({ acct, store, dav = realDav, shouldStop = () => false }) {
  const failed = []
  let calDav = null
  for (const kind of ['calendar', 'task', 'card']) {
    if (shouldStop()) break
    const spec = KINDS[kind]
    const collections = spec.pick ? spec.pick(calDav ??= await calDavCollections(acct, dav)) : await spec.list(acct, dav)
    store.setCollections(kind, collections.map((c) => ({ href: c.href, name: c.displayname })))
    store.setMeta(listedKey(kind), 1)
    for (const c of collections) {
      if (shouldStop()) break
      try {
        await syncCollection({ acct, store, dav, kind, collection: c.href })
      } catch (err) {
        if (davErrorResponse(err, acct).code === 'dav_unreachable') throw err
        failed.push({ collection: c.href, error: String((err && err.message) || err).slice(0, 200) })
      }
    }
  }
  return { ...store.davCounts(), failed }
}
