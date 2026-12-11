import { queuePut, queueDelete } from './davOps.js'
import { trimEndChar } from '../trim.js'

const hrefIn = (collection, uid, ext) => `${trimEndChar(String(collection), '/')}/${encodeURIComponent(uid)}${ext}`

function known(store, kind, collection) {
  return typeof collection === 'string' && collection.startsWith('/') && store.collections(kind).some((c) => c.href === collection)
}

const etagAt = (store, kind, collection, href) => store.objectEtags(kind, collection).get(href) || ''

export function queueSave(store, { kind, collection, uid, href, data }) {
  if (!known(store, kind, collection)) return null
  const target = typeof href === 'string' && href.startsWith('/') ? href : hrefIn(collection, uid, kind === 'calendar' ? '.ics' : '.vcf')
  queuePut(store, { kind, collection, href: target, uid, data, etag: etagAt(store, kind, collection, target) })
  return { success: true, uid, etag: '', queued: true }
}

export function queueRemove(store, { kind, collection, uid, href }) {
  if (!known(store, kind, collection)) return null
  const target = typeof href === 'string' && href.startsWith('/') ? href : hrefIn(collection, uid, kind === 'calendar' ? '.ics' : '.vcf')
  if (!store.objectEtags(kind, collection).has(target)) return null
  queueDelete(store, { kind, collection, href: target, etag: etagAt(store, kind, collection, target) })
  return { success: true, queued: true }
}
