import { queuePut, queueDelete, MOVE_KEPT } from './davOps.js'
import { targetHrefs } from '../davNames.js'
import { sameHref } from '../dav.js'

function known(store, kind, collection) {
  return typeof collection === 'string' && collection.startsWith('/') && store.collections(kind).some((c) => c.href === collection)
}

export const CHANGED = 'It was changed elsewhere meanwhile. Open it again.'

const queuedKind = (store, href) => store.pending().filter((op) => (op.kind === 'dav-put' || op.kind === 'dav-delete') && sameHref(op.payload.href, href)).at(-1)?.kind

const queuedAt = (store, href) => queuedKind(store, href) === 'dav-put'

const storedEtag = (store, kind, collection, href) => [...store.objectEtags(kind, collection)].find(([known]) => sameHref(known, href))?.[1]

const extOf = (kind) => (kind === 'card' ? '.vcf' : '.ics')

const ALREADY = { calendar: 'This event is already in your calendar.', task: 'This task already exists.', card: 'This contact already exists.' }

export function queueSave(store, { kind, collection, uid, href, data, create, seen, from }) {
  if (!known(store, kind, collection)) return null
  const targets = targetHrefs(collection, uid, extOf(kind), href)
  const target = targets.find((t) => storedEtag(store, kind, collection, t) !== undefined || queuedAt(store, t)) ?? targets[0]
  const stored = storedEtag(store, kind, collection, target)
  if (create && (stored !== undefined || queuedAt(store, target))) return { conflict: ALREADY[kind] }
  if (!create && seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  const isNew = create || (!href && seen === undefined && stored === undefined && !queuedAt(store, target))
  queuePut(store, { kind, collection, href: target, uid, data, etag: create ? '' : stored ?? seen ?? '', create: isNew, from })
  return { success: true, uid, etag: '', queued: true }
}

const movesAway = (href) => (op) => op.kind === 'dav-put' && !!op.payload.from && !op.payload.superseded && sameHref(op.payload.from, href)

const pendingMove = (store, href) => store.pending().find(movesAway(href))

const refusedMove = (store, href) => store.failedOps().some((op) => movesAway(href)(op) && !op.payload.copied)

export const blocksMove = (store, href, moved) => !!pendingMove(store, href) || (moved && refusedMove(store, href))

export function queueRemove(store, { kind, collection, uid, href, seen, parent, moved }) {
  if (!known(store, kind, collection)) return null
  const etags = store.objectEtags(kind, collection)
  const targets = targetHrefs(collection, uid, extOf(kind), href)
  const deleting = targets.find((t) => queuedKind(store, t) === 'dav-delete')
  if (deleting) {
    store.removeObjects(kind, [deleting])
    return { success: true, queued: true }
  }
  const target = targets.find((t) => etags.has(t)) ?? (href && pendingMove(store, href) ? href : undefined)
  const stored = etags.get(target)
  const move = target && pendingMove(store, target)
  if (!move && moved && refusedMove(store, target || href)) return { conflict: MOVE_KEPT }
  if (target === undefined) return null
  if (seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  const after = parent && store.pending().find((op) => op.kind === 'dav-delete' && op.payload.href === parent)?.id
  const object = move && store.davObjects(kind, collection).find((o) => o.href === target)
  queueDelete(store, { kind, collection, href: target, etag: stored, after, waitsFor: move?.id, object: object && { etag: object.etag, uid: object.uid, data: object.data } })
  return { success: true, queued: true }
}
