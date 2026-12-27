import { queuePut, queueDelete } from './davOps.js'
import { targetHrefs } from '../davNames.js'
import { sameHref } from '../dav.js'

function known(store, kind, collection) {
  return typeof collection === 'string' && collection.startsWith('/') && store.collections(kind).some((c) => c.href === collection)
}

export const CHANGED = 'It was changed elsewhere meanwhile. Open it again.'

const queuedAt = (store, href) => {
  const ops = store.pending().filter((op) => (op.kind === 'dav-put' || op.kind === 'dav-delete') && sameHref(op.payload.href, href))
  return ops.length > 0 && ops[ops.length - 1].kind === 'dav-put'
}

const storedEtag = (store, kind, collection, href) => [...store.objectEtags(kind, collection)].find(([known]) => sameHref(known, href))?.[1]

const extOf = (kind) => (kind === 'card' ? '.vcf' : '.ics')

const ALREADY = { calendar: 'This event is already in your calendar.', task: 'This task already exists.', card: 'This contact already exists.' }

export function queueSave(store, { kind, collection, uid, href, data, create, seen, move }) {
  if (!known(store, kind, collection)) return null
  const targets = targetHrefs(collection, uid, extOf(kind), href)
  const target = targets.find((t) => storedEtag(store, kind, collection, t) !== undefined || queuedAt(store, t)) ?? targets[0]
  const stored = storedEtag(store, kind, collection, target)
  if (create && (stored !== undefined || queuedAt(store, target))) return { conflict: ALREADY[kind] }
  if (!create && seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  const isNew = create || (!href && seen === undefined && stored === undefined && !queuedAt(store, target))
  queuePut(store, { kind, collection, href: target, uid, data, etag: create ? '' : stored ?? seen ?? '', create: isNew, move })
  return { success: true, uid, etag: '', queued: true }
}

export function queueRemove(store, { kind, collection, uid, href, seen, parent }) {
  if (!known(store, kind, collection)) return null
  const etags = store.objectEtags(kind, collection)
  const target = targetHrefs(collection, uid, extOf(kind), href).find((t) => etags.has(t))
  const stored = etags.get(target)
  if (stored === undefined) return null
  if (seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  const after = parent && store.pending().find((op) => op.kind === 'dav-delete' && op.payload.href === parent)?.id
  queueDelete(store, { kind, collection, href: target, etag: stored, after })
  return { success: true, queued: true }
}
