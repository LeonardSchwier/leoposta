import { queuePut, queueDelete, calendarDraftRevision, MOVE_KEPT, isKeptMove } from './davOps.js'
import { targetHrefs } from '../davNames.js'
import { sameHref, validCalendarRevision } from '../dav.js'
import { blocks, unfoldLines, parseProperty, uidText } from '../ics.js'

function known(store, kind, collection) {
  return typeof collection === 'string' && collection.startsWith('/') && store.collections(kind).some((c) => c.href === collection)
}

export const UNVERIFIED = 'The event version could not be verified. Refresh the calendar online and open the event again.'
export const CHANGED = 'It was changed elsewhere meanwhile. Open it again.'

const latestAt = (store, href, kind) => store.pending().findLast((op) =>
  (op.kind === 'dav-put' || op.kind === 'dav-delete') && (!kind || op.payload.type === kind) && sameHref(op.payload.href, href))

const queuedKind = (store, href) => latestAt(store, href)?.kind

function matchesDraft(op, draftRevision) {
  return op?.kind !== 'dav-put' || (typeof draftRevision === 'string' && draftRevision.length === 64 && draftRevision === calendarDraftRevision(op.payload.data))
}

export function calendarUpdate(store, href, save, from, moveSource, displayed) {
  const path = href || from
  if (typeof path !== 'string' || !path) return null
  const op = latestAt(store, path, 'calendar')
  if (op?.kind === 'dav-delete') {
    const retry = !href && op.payload.waitsFor && store.failedOps().some((put) =>
      put.id === op.payload.waitsFor && movesAway(path)(put) && !put.payload.copied)
    return retry ? null : { conflict: CHANGED }
  }
  if (displayed && !matchesDraft(op, displayed.draftRevision)) return { conflict: CHANGED }
  if (!op) {
    const kept = retainedMove(store, path)
    if (kept?.retry && displayed && !matchesDraft(store.failedOps().find((o) => o.id === kept.retry.id), displayed.draftRevision)) return { conflict: CHANGED }
    if (kept) return href && save ? kept : { conflict: CHANGED }
  }
  if (save && op && !op.payload.superseded && (op.payload.from || (href ? displayed : moveSource !== undefined))) {
    return save(store, href ? op.payload.href : undefined) ?? { conflict: CHANGED }
  }
  return null
}

const queuedAt = (store, href) => queuedKind(store, href) === 'dav-put'

const storedEtag = (store, kind, collection, href) => [...store.objectEtags(kind, collection)].find(([known]) => sameHref(known, href))?.[1]

const extOf = (kind) => (kind === 'card' ? '.vcf' : '.ics')

const ALREADY = { calendar: 'This event is already in your calendar.', task: 'This task already exists.', card: 'This contact already exists.' }

function eventMatches(data, uid) {
  const events = blocks(unfoldLines(data), 'VEVENT')
  return events.length > 0 && events.every((event) => {
    let depth = 0
    let found = false
    for (const line of event.slice(1, -1)) {
      if (/^BEGIN:/i.test(line)) depth++
      else if (/^END:/i.test(line)) depth--
      else if (!depth && /^UID[;:]/i.test(line)) {
        if (found || uidText(parseProperty(line)?.value) !== uidText(uid)) return false
        found = true
      }
    }
    return found
  })
}

// A local create can finish after the editor opens. Only its own confirmed bytes
// may acquire the provider's ETag. Ordinary downloaded copies have no such proof.
export function publishedCalendarDraft(store, { calendar, href, uid, seen, draftRevision }) {
  if (seen !== '' || typeof href !== 'string' || !href.startsWith('/') || typeof uid !== 'string' || !uid ||
      typeof draftRevision !== 'string' || draftRevision.length !== 64 || !known(store, 'calendar', calendar)) return null
  const row = store.publishedCalendar(calendar, href)
  if (!row || row.uid !== uid || !validCalendarRevision(row.etag) ||
      calendarDraftRevision(row.data) !== draftRevision || !eventMatches(row.data, uid)) return null
  const unresolved = (op) => op.payload.type === 'calendar' &&
    (sameHref(op.payload.href, href) || (op.payload.from && sameHref(op.payload.from, href)))
  if (store.pending().some(unresolved) || store.failedOps().some(unresolved)) return null
  return row.etag
}

function queueCalendarMove(store, { kind, collection, uid, href, data, create, from, moveSource, draftRevision }) {
  const source = moveSource?.calendar
  if (kind !== 'calendar' || href || create || typeof from !== 'string' || !from.startsWith('/') ||
      !known(store, kind, source) || !known(store, kind, collection) || sameHref(source, collection) ||
      !sameHref(from.slice(0, from.lastIndexOf('/')), source) || typeof uid !== 'string' || !uid.trim()) return { conflict: CHANGED }
  const original = store.davObjects(kind, source).find((row) => row.href === from)
  if (!original || !original.uid || uidText(original.uid) !== uidText(uid) ||
      !eventMatches(original.data, uid) || !eventMatches(data, uid)) return { conflict: CHANGED }
  const revision = moveSource.etag === undefined ? '' : moveSource.etag
  const op = latestAt(store, from, kind)
  if (revision !== original.etag || op?.kind === 'dav-delete' || !matchesDraft(op, draftRevision)) return { conflict: CHANGED }
  if (!revision && !(op?.payload.create && op.folder === source && op.payload.data === original.data)) return { conflict: CHANGED }
  if (revision && (!original.verified || !validCalendarRevision(revision))) return { conflict: CHANGED }
  const targets = targetHrefs(collection, uid, '.ics')
  if (targets.some((t) => latestAt(store, t, kind)) || store.davObjects(kind, collection).some((o) =>
    targets.some((t) => sameHref(t, o.href)) || uidText(o.uid) === uidText(uid))) return { conflict: ALREADY.calendar }
  return store.transaction(() => {
    const waitsFor = queuePut(store, { kind, collection, href: targets[0], uid, data, create: true, from })
    const { etag, uid: originalUid, data: originalData } = original
    queueDelete(store, { kind, collection: source, href: from, etag, waitsFor, object: { etag, verified: original.verified, uid: originalUid, data: originalData } })
    return { success: true, uid, etag: '', queued: true, sourceQueued: true }
  })
}

export function queueSave(store, request) {
  const { kind, collection, uid, href, data, create, seen, from, moveSource } = request
  if (moveSource !== undefined) return queueCalendarMove(store, request)
  if (kind === 'calendar' && !create && (href || from)) {
    const conflict = calendarUpdate(store, href, undefined, from)
    if (conflict) return conflict
  }
  if (!known(store, kind, collection)) return null
  const targets = targetHrefs(collection, uid, extOf(kind), href)
  const target = targets.find((t) => storedEtag(store, kind, collection, t) !== undefined || queuedAt(store, t)) ?? targets[0]
  const stored = storedEtag(store, kind, collection, target)
  if (create && (stored !== undefined || queuedAt(store, target))) return { conflict: ALREADY[kind] }
  if (!create && seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  if (kind === 'calendar' && !create && !href && !from && (stored !== undefined || queuedAt(store, target))) return { conflict: CHANGED }
  if (kind === 'calendar' && !create && href) {
    const draft = latestAt(store, target, kind)
    if (!matchesDraft(draft, request.draftRevision)) return { conflict: CHANGED }
    if (draft?.kind === 'dav-put' && draft.payload.create) {
      if (seen) return { conflict: CHANGED }
    } else {
      if (!validCalendarRevision(seen) || !store.objectEtags(kind, collection, true).get(target)) return { conflict: UNVERIFIED }
      if (stored !== seen) return { conflict: CHANGED }
    }
  }
  const isNew = create || (!href && seen === undefined && stored === undefined && !queuedAt(store, target))
  queuePut(store, { kind, collection, href: target, uid, data, etag: create ? '' : stored ?? seen ?? '', create: isNew, from })
  return { success: true, uid, etag: '', queued: true }
}

function retainedMove(store, href) {
  const failed = store.failedOps()
  const held = failed.filter((op) => isKeptMove(op) && sameHref(op.payload.href, href))
  if (!held.length) return null
  if (held.length !== 1) return { conflict: CHANGED }
  const [last] = held
  let root = last
  while (root.payload.waitsFor) {
    const previous = failed.find((op) => op.id === root.payload.waitsFor)
    if (!previous || previous.id >= root.id || previous.kind !== 'dav-put' || previous.payload.type !== 'calendar' ||
        previous.payload.copied || previous.payload.superseded || !sameHref(previous.payload.href, root.payload.from)) return { conflict: CHANGED }
    root = previous
  }
  const removals = failed.filter((op) => op.kind === 'dav-delete' && op.payload.waitsFor === root.id)
  const removal = removals[0]
  if (removals.length !== 1 || !removal.payload.object || !root.payload.from ||
      !sameHref(removal.payload.href, root.payload.from) || latestAt(store, root.payload.from, 'calendar')) return { conflict: CHANGED }
  const { href: source, etag, object } = removal.payload
  if (!removal.payload.verified || !object.verified || !validCalendarRevision(etag) || object.etag !== etag || !object.uid || object.uid !== last.payload.uid ||
      storedEtag(store, 'calendar', removal.folder, source) !== etag) return { conflict: CHANGED }
  return { retry: { id: last.id, href: source, collection: removal.folder, etag } }
}

export function retryCalendarMove(store, retry, { href, collection, uid, data }, observed) {
  const previous = retainedMove(store, href)?.retry
  if (previous?.id !== retry.id || previous.etag !== retry.etag || previous.href !== retry.href ||
      observed !== '"' + retry.etag + '"' || latestAt(store, href, 'calendar')) return { conflict: CHANGED }
  const held = store.failedOps().find((op) => op.id === retry.id)
  if (held.folder !== collection || held.payload.uid !== uid || !known(store, 'calendar', collection) ||
      !known(store, 'calendar', previous.collection) || storedEtag(store, 'calendar', collection, href) !== '') return { conflict: CHANGED }
  return store.transaction(() => {
    queuePut(store, { kind: 'calendar', collection, href: held.payload.href, data, create: true, uid, from: retry.href })
    const removed = queueRemove(store, { kind: 'calendar', collection: previous.collection, href: retry.href, uid, seen: retry.etag, moved: true })
    if (!removed?.queued) throw new Error(CHANGED)
    return { success: true, uid, etag: '', queued: true }
  })
}

const movesAway = (href) => (op) => op.kind === 'dav-put' && !!op.payload.from && !op.payload.superseded && sameHref(op.payload.from, href)

const pendingMove = (store, href) => store.pending().find(movesAway(href))

const refusedMove = (store, href) => store.failedOps().some((op) => movesAway(href)(op) && !op.payload.copied)

export const hasCalendarDraft = (store, href) => latestAt(store, href, 'calendar')?.kind === 'dav-put'

export const blocksMove = (store, href, moved) => !!pendingMove(store, href) || (moved && refusedMove(store, href))

export function queueRemove(store, { kind, collection, uid, href, seen, parent, moved, draftRevision }) {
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
  if (kind === 'calendar') {
    const draft = latestAt(store, target, kind)
    if (!matchesDraft(draft, draftRevision)) return { conflict: CHANGED }
    const created = draft?.kind === 'dav-put' && draft.payload.create && draft.folder === collection
    const unresolvedMove = move && !stored && seen === undefined
    if (!created && !unresolvedMove && (seen === '' || !validCalendarRevision(store.objectEtags(kind, collection, true).get(target)))) return { conflict: UNVERIFIED }
    if (created && seen) return { conflict: CHANGED }
  }
  if (seen !== undefined && stored && stored !== seen) return { conflict: CHANGED }
  const after = parent && store.pending().find((op) => op.kind === 'dav-delete' && op.payload.href === parent)?.id
  const object = move && store.davObjects(kind, collection).find((o) => o.href === target)
  queueDelete(store, { kind, collection, href: target, etag: stored, after, waitsFor: move?.id, object: object && { etag: object.etag, verified: object.verified, uid: object.uid, data: object.data } })
  return { success: true, queued: true }
}
