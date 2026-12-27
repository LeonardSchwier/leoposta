import { Router } from 'express'
import { resolveAccount, state, invalidateAccountDavCache } from '../lib/state.js'
import {
  davRequest, resolveDavBase, extractResponseSet, extractAddressData, joinDavPath, multigetWithRetry,
  isDavConfigured, davErrorResponse, sameHref, DavNotConfiguredError, decodeXmlText, hrefPath
} from '../lib/dav.js'
import { parseVcf, parseCard, storablePhoto, MAX_CARDS_PER_IMPORT } from '../lib/vcf.js'
import { TTL_LONG } from '../lib/davcache.js'
import { trimEndChar } from '../lib/trim.js'
import { importBody } from '../lib/importBody.js'
import { missingEntries, refuseExport } from '../lib/davExport.js'
import { listAddressBooks } from '../lib/davCollections.js'
import { davFromCopy } from '../lib/offline/davFallback.js'
import { copyBooks, copyContacts } from '../lib/offline/read.js'
import { queueSave, queueRemove } from '../lib/offline/davQueue.js'
import { targetHrefs, atUidName } from '../lib/davNames.js'

const router = Router()

function davAccount(req) {
  const acct = resolveAccount(req)
  return acct && isDavConfigured(acct) ? acct : null
}

function fail(res, err, acct, what) {
  const r = davErrorResponse(err, acct, 'CardDAV')
  if (r.status >= 500) console.error(`CardDAV ${what} error:`, err && err.message)
  res.status(r.status).json({ error: r.error, code: r.code })
}

function cardPaths(basePath, book, uid, href) {
  return targetHrefs(joinDavPath(basePath, book), uid, '.vcf', href)
}

function lastSegment(href) {
  const seg = trimEndChar(String(href || ''), '/').split('/').pop() || ''
  try { return decodeURIComponent(seg) } catch { return seg }
}

router.get('/contacts/calendars', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return res.json({ configured: false, addressBooks: [] })
  try {
    const cacheKey = `books|${acct.id}`
    const cached = state.davCache.get(cacheKey)
    if (cached) return res.json(cached)
    const books = await listAddressBooks(acct)
    const payload = { configured: true, addressBooks: books }
    state.davCache.set(cacheKey, payload, TTL_LONG)
    res.json(payload)
  } catch (err) {
    if (await davFromCopy(res, err, acct, copyBooks)) return
    fail(res, err, acct, 'address books')
  }
})

async function fetchBookContacts(acct, book, listed = []) {
  const basePath = (await resolveDavBase(acct, 'cards')).basePath
  const profind = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
<d:getetag/>
<d:getcontenttype/>
<d:resourcetype/>
  </d:prop>
</d:propfind>`
  const urlPath = joinDavPath(basePath, book) + '/'
  const r = await davRequest('PROPFIND', urlPath, profind, null, acct)
  const entries = extractResponseSet(r.body)
    .filter(e => !sameHref(e.href, urlPath) && !e.resourcetype.includes('collection'))
  listed.push(...entries.map((e) => e.href))
  let contacts = []
  if (entries.length) {
    const fetchBatch = async (hrefs) => {
      const report = `<?xml version="1.0" encoding="utf-8"?>
<c:addressbook-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">
  <d:prop>
<d:getetag/>
<c:address-data content-type="text/vcard"/>
  </d:prop>
${hrefs.join('')}
</c:addressbook-multiget>`
      const r2 = await davRequest('REPORT', urlPath, report, null, acct, 0)
      return extractAddressData(r2.body)
    }
    const allCards = await multigetWithRetry(urlPath, entries.map(e => `<d:href>${e.href}</d:href>`), fetchBatch, acct, { maxBatch: 100, minBatch: 25, concurrency: 6 })
    contacts = allCards.map(c => {
      const vcf = decodeXmlText(c.vcf)
      const card = parseCard(vcf)
      const fallbackId = lastSegment(c.href).replace(/\.vcf$/i, '')
      return {
        ...card,
        uid: card.uid || fallbackId,
        name: card.name || card.email || fallbackId || '(unknown)',
        vcf, href: c.href, etag: c.etag || '', bookUri: book
      }
    })
  }
  return contacts
}

const inflight = new Map()
function loadBookContacts(acct, book, cacheKey) {
  if (inflight.has(cacheKey)) return inflight.get(cacheKey)
  const epoch = state.davCache.epoch()
  const p = fetchBookContacts(acct, book)
    .then((contacts) => {
      if (state.davCache.epoch() === epoch) state.davCache.set(cacheKey, contacts, TTL_LONG)
      return contacts
    })
    .finally(() => inflight.delete(cacheKey))
  inflight.set(cacheKey, p)
  return p
}

router.get('/contacts', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'contacts')
  try {
    const { book, q } = req.query
    if (!book || typeof book !== 'string') return res.status(400).json({ error: 'book param required' })
    const cacheKey = `contacts|${acct.id}|${book}`
    const cached = state.davCache.peek(cacheKey)
    let contacts
    if (req.query.fresh === '1') contacts = await fetchBookContacts(acct, book)
    else if (cached && !cached.stale) contacts = cached.value
    else if (cached) {
      contacts = cached.value
      loadBookContacts(acct, book, cacheKey).catch((err) => console.error('[carddav] background refresh failed:', err && err.message))
    } else contacts = await loadBookContacts(acct, book, cacheKey)

    let filtered = contacts
    if (typeof q === 'string' && q.trim()) {
      const lq = q.trim().toLowerCase()
      filtered = contacts.filter(c =>
        c.name.toLowerCase().includes(lq) ||
        c.emails.some(e => e.toLowerCase().includes(lq)) ||
        (c.org || '').toLowerCase().includes(lq) ||
        c.phones.some(p => p.includes(lq)))
    }
    filtered = [...filtered].sort((a, b) => a.name.localeCompare(b.name))
    res.json({ contacts: filtered.map((c) => ({ ...c, href: hrefPath(decodeXmlText(c.href)) })), total: contacts.length })
  } catch (err) {
    const { book, q } = req.query
    if (typeof book === 'string' && await davFromCopy(res, err, acct, (store) => copyContacts(store, { book, q }))) return
    fail(res, err, acct, 'contacts')
  }
})

router.put('/contact', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'contact PUT')
  try {
    const { book, vcf, href } = req.body || {}
    if (!book || !vcf) return res.status(400).json({ error: 'book and vcf required' })
    const { cards, errors } = parseVcf(vcf)
    if (errors.length) return res.status(400).json({ error: errors[0], errors })
    if (cards.length !== 1) return res.status(400).json({ error: 'PUT /contact accepts exactly one card' })
    const basePath = (await resolveDavBase(acct, 'cards')).basePath
    const card = { ...cards[0], raw: storablePhoto(cards[0].raw) }
    req.offlineQueue = (store) => queueSave(store, { kind: 'card', collection: book, uid: card.uid, href, data: card.raw })
    const r = await atUidName(cardPaths(basePath, book, card.uid, href), (path) => davRequest('PUT', path, card.raw, 'text/vcard; charset=utf-8', acct))
    invalidateAccountDavCache(acct.id)
    res.json({ success: true, uid: card.uid, etag: r.headers.etag || '' })
  } catch (err) {
    if (req.offlineQueue && await davFromCopy(res, err, acct, req.offlineQueue)) return
    fail(res, err, acct, 'contact PUT')
  }
})

router.delete('/contact', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'contact DELETE')
  try {
    const { book, uid, href } = req.query
    if (!book || (!uid && !href)) return res.status(400).json({ error: 'book and uid (or href) required' })
    req.offlineQueue = (store) => queueRemove(store, { kind: 'card', collection: book, uid, href })
    const basePath = (await resolveDavBase(acct, 'cards')).basePath
    await atUidName(cardPaths(basePath, book, uid, href), (path) => davRequest('DELETE', path, null, null, acct))
    invalidateAccountDavCache(acct.id)
    res.json({ success: true })
  } catch (err) {
    if (req.offlineQueue && await davFromCopy(res, err, acct, req.offlineQueue)) return
    fail(res, err, acct, 'contact DELETE')
  }
})

router.get('/contacts/export', async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'export')
  try {
    const { book } = req.query
    if (!book || typeof book !== 'string') return res.status(400).json({ error: 'book param required' })
    const listed = []
    const contacts = await fetchBookContacts(acct, book, listed)
    if (refuseExport(res, missingEntries(listed, contacts).length, contacts.length, 'address book')) return
    res.type('text/vcard').send(contacts.map((c) => c.vcf.trim().replace(/\r?\n/g, '\r\n') + '\r\n').join(''))
  } catch (err) {
    fail(res, err, acct, 'export')
  }
})

router.post('/contacts/import', importBody, async (req, res) => {
  const acct = davAccount(req)
  if (!acct) return fail(res, new DavNotConfiguredError(), null, 'import')
  try {
    const { book, vcf } = req.body || {}
    if (!book || !vcf) return res.status(400).json({ error: 'book and vcf required' })
    const { cards, errors, overLimit = 0 } = parseVcf(vcf)
    if (!cards.length) return res.status(400).json({ error: errors[0] || 'no cards found', errors })
    const unreadable = [
      ...(overLimit ? errors.slice(0, -1) : errors),
      ...Array(overLimit).fill(`over the limit of ${MAX_CARDS_PER_IMPORT} cards per import`)
    ].map((error) => ({ uid: '', error }))
    const total = cards.length + unreadable.length
    const basePath = (await resolveDavBase(acct, 'cards')).basePath
    let imported = 0
    const failed = []
    for (const card of cards) {
      try {
        await atUidName(cardPaths(basePath, book, card.uid), (path) => davRequest('PUT', path, storablePhoto(card.raw), 'text/vcard; charset=utf-8', acct))
        imported++
      } catch (e) {
        if (davErrorResponse(e, acct).code === 'dav_unreachable') throw e
        failed.push({ uid: card.uid, error: String(e.message).slice(0, 200) })
      }
    }
    invalidateAccountDavCache(acct.id)
    if (!imported && failed.length) {
      return res.status(502).json({ error: `The server rejected all ${failed.length} contact(s): ${failed[0].error}`, imported, total, failed: [...unreadable, ...failed] })
    }
    res.json({ success: true, imported, total, failed: [...unreadable, ...failed] })
  } catch (err) {
    fail(res, err, acct, 'import')
  }
})

export default router
