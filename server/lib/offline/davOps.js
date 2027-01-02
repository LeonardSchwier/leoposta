import crypto from 'node:crypto'
import { isDavLocked } from '../credentialLocks.js'
import { davErrorResponse, sameHref, strongCalendarTag, validCalendarRevision } from '../dav.js'
import { realDav } from '../davCollections.js'
import { uidHrefs, refusesName } from '../davNames.js'
import { unfoldLines, parseProperty, unescapeText, uidText } from '../ics.js'

const KINDS = {
  calendar: { type: 'text/calendar; charset=utf-8', ext: '.ics' },
  card: { type: 'text/vcard; charset=utf-8', ext: '.vcf' },
  task: { type: 'text/calendar; charset=utf-8', ext: '.ics' },
}
const UID_LINE = /^UID(?:;[^:\r\n]*)?:(.*(?:\r?\n[ \t].*)*)/im
const DAV_OPS = new Set(['dav-put', 'dav-delete'])

export const calendarDraftRevision = (ics) => crypto.createHash('sha256').update(ics).digest('hex')

export const isDavOp = (op) => DAV_OPS.has(op.kind)

const uidOf = (data) => UID_LINE.exec(data)?.[1].replace(/\r?\n[ \t]/g, '').trim() || ''

const pendingPuts = (store, href) => store.pending().filter((op) => op.kind === 'dav-put' && op.payload.href === href)

export const MOVE_KEPT = 'The event could not be moved to the other calendar, so it was kept where it was.'

const waitingFor = (store, id) => store.pending().filter((op) => op.payload.waitsFor === id)

function release(store, id) {
  for (const op of waitingFor(store, id)) {
    const { waitsFor, ...payload } = op.payload
    store.setPayload(op.id, payload)
  }
}

function finish(store, id) {
  store.transaction(() => {
    release(store, id)
    store.completeOp(id)
  })
}

function keptAsCopy(store, op, message) {
  store.transaction(() => {
    store.setPayload(op.id, { ...op.payload, copied: true })
    release(store, op.id)
    store.failOp(op.id, message)
  })
}

export const isKeptMove = (op) => op.kind === 'dav-put' && op.payload.unsaved && !!(op.payload.waitsFor || op.payload.recovery)

function replaceKeptEdit(store, href) {
  const kept = store.failedOps().filter((op) => isKeptMove(op) && sameHref(op.payload.href, href))
  for (const op of kept) store.setPayload(op.id, { ...op.payload, unsaved: false, superseded: true })
  return kept.length > 0
}

export function supersedeMoves(store, from) {
  const puts = [...store.pending(), ...store.failedOps()].filter((op) => op.kind === 'dav-put' && op.payload.from && sameHref(op.payload.from, from))
  for (const op of puts) store.setPayload(op.id, { ...op.payload, superseded: true })
  return puts.flatMap((op) => waitingFor(store, op.id))
}

function showSource(store, { folder, payload: { type, href, object } }) {
  if (object) store.upsertObjects(type, folder, [{ href, ...object }])
}

export function queuePut(store, { kind, collection, href, uid, data, etag, create, from }) {
  return store.transaction(() => {
    const recovered = kind === 'calendar' && replaceKeptEdit(store, href)
    const earlier = pendingPuts(store, href)
    for (const op of earlier) store.completeOp(op.id)
    const base = earlier.length ? earlier[0].payload.etag : etag || ''
    const created = earlier.length ? earlier[0].payload.create : create
    const first = earlier.length && created ? earlier[0].payload.first ?? earlier[0].payload.data : undefined
    const source = from || earlier[0]?.payload.from
    const superseded = !from && earlier[0]?.payload.superseded
    const prerequisite = from && kind === 'calendar' && store.pending().findLast((op) =>
      op.kind === 'dav-put' && op.payload.type === kind && op.payload.from && !op.payload.superseded && sameHref(op.payload.href, from))
    const waitsFor = from ? prerequisite?.id : earlier[0]?.payload.waitsFor
    const recovery = recovered || earlier[0]?.payload.recovery
    const bound = [...earlier.flatMap((put) => waitingFor(store, put.id)), ...(from ? supersedeMoves(store, from) : [])]
    const verified = kind === 'calendar' && !!base && store.objectEtags(kind, collection, true).get(href) === base
    store.upsertObjects(kind, collection, [{ href, etag: base, verified, uid: uid || uidOf(data), data }])
    const id = store.enqueue({ kind: 'dav-put', folder: collection, uid: 0, payload: { type: kind, href, uid: uid || uidOf(data), data, etag: base, ...(verified ? { verified: true } : {}), ...(created ? { create: true } : {}), ...(source ? { from: source } : {}), ...(waitsFor ? { waitsFor } : {}), ...(recovery ? { recovery: true } : {}), ...(superseded ? { superseded } : {}), ...(first ? { first } : {}) } })
    for (const op of bound) {
      if (op.kind === 'dav-put') {
        store.setPayload(op.id, { ...op.payload, waitsFor: id })
        continue
      }
      store.completeOp(op.id)
      store.enqueue({ kind: op.kind, folder: op.folder, uid: 0, payload: { ...op.payload, waitsFor: id } })
    }
    return id
  })
}

export function queueDelete(store, { kind, collection, href, etag, after, waitsFor, object }) {
  let id = 0
  store.transaction(() => {
    const made = pendingPuts(store, href).find((op) => op.payload.create)
    const versions = made ? [made.payload.first ?? made.payload.data, made.payload.data] : undefined
    store.removeObjects(kind, [href])
    id = store.enqueue({ kind: 'dav-delete', folder: collection, uid: 0, payload: { type: kind, href, ...(kind === 'calendar' && etag ? { verified: true } : {}), etag: etag || '', ...(versions ? { versions } : {}), ...(after ? { after } : {}), ...(waitsFor ? { waitsFor, object } : {}) } })
  })
  return id
}

const stripQuotes = (value) => String(value || '').replace(/^W\//, '').replace(/"/g, '')
const responseTag = (kind, response) => kind === 'calendar' ? strongCalendarTag(response.headers?.etag) : stripQuotes(response.headers?.etag)
const quoted = (etag) => `"${etag}"`

async function putCopy({ acct, store, dav, op }) {
  const { type, href, data } = op.payload
  const spec = KINDS[type]
  const copyUid = `${op.payload.uid || 'item'}-offline-${crypto.randomBytes(4).toString('hex')}`
  const copyData = data.replace(new RegExp(UID_LINE.source, 'gim'), () => `UID:${copyUid}`)
  const copyHref = `${href.slice(0, href.lastIndexOf('/') + 1)}offline-${crypto.randomBytes(8).toString('hex')}${spec.ext}`
  const r = await dav.request('PUT', copyHref, copyData, spec.type, acct, undefined, { 'If-None-Match': '*' })
  const etag = responseTag(type, r)
  store.upsertObjects(type, op.folder, [{ href: copyHref, etag, verified: type === 'calendar' && !!etag, uid: copyUid, data: copyData }])
}

const VOLATILE = /^(PRODID|VERSION|CALSCALE)[;:]/i
const fingerprint = (data) => unfoldLines(String(data)).filter((line) => line && !VOLATILE.test(line)).join('\n')
const sameObject = (a, b) => fingerprint(a) === fingerprint(b)

const STAMPS = new Set(['PRODID', 'VERSION', 'CALSCALE', 'DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'SEQUENCE', 'REV'])
const SINGLE_TEXT = new Set(['UID', 'FN', 'NOTE', 'SUMMARY', 'LOCATION', 'DESCRIPTION', 'TITLE', 'ROLE'])

function facts(data) {
  const out = []
  const components = [0]
  let serial = 0
  let inZone = false
  for (const line of unfoldLines(data)) {
    if (/^(BEGIN|END):VTIMEZONE/i.test(line)) { inZone = /^BEGIN/i.test(line); continue }
    const p = !inZone && parseProperty(line)
    if (!p || STAMPS.has(p.name)) continue
    const params = Object.entries(p.params).sort(([a], [b]) => a.localeCompare(b))
    const value = SINGLE_TEXT.has(p.name) ? unescapeText(p.value) : p.value
    if (p.name === 'BEGIN') components.push(++serial)
    out.push(JSON.stringify([components.at(-1), p.name, params, value]))
    if (p.name === 'END' && components.length > 1) components.pop()
  }
  return out
}

function holdsAll(server, local) {
  const left = facts(server)
  return facts(local).every((fact) => {
    const at = left.indexOf(fact)
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  })
}

const sameFacts = (a, b) => holdsAll(a, b) && holdsAll(b, a)

async function readServer({ acct, dav }, href) {
  const r = await dav.request('GET', href, null, null, acct)
  return { data: r.body, etag: stripQuotes(r.headers && r.headers.etag), strong: strongCalendarTag(r.headers?.etag) }
}

const deletesOf = (store, href) => store.pending().filter((op) => op.kind === 'dav-delete' && op.payload.href === href)

function follow(store, href, etag) {
  if (!etag) return
  for (const op of deletesOf(store, href)) store.setPayload(op.id, { ...op.payload, etag, ...(op.payload.type === 'calendar' ? { verified: true } : {}) })
}

async function sendPut({ acct, store, dav, op }, headers) {
  const { type, href, data } = op.payload
  const r = await dav.request('PUT', href, data, KINDS[type].type, acct, undefined, headers)
  let etag = responseTag(type, r)
  const publishedDraft = type === 'calendar' && !!etag && op.payload.create === true && headers['If-None-Match'] === '*'
  if (!etag && deletesOf(store, href).length) {
    const current = await readServer({ acct, dav }, href)
    if (sameObject(current.data, data)) etag = type === 'calendar' ? current.strong : current.etag
  }
  store.upsertObjects(type, op.folder, [{ href, etag, publishedDraft, verified: type === 'calendar' && !!etag, uid: op.payload.uid, data }])
  follow(store, href, etag)
  finish(store, op.id)
  return 'done'
}

function renamed({ store, op }) {
  const { type, href, data, etag, uid } = op.payload
  const [own, fallback] = uidHrefs(href.slice(0, href.lastIndexOf('/')), uid, KINDS[type].ext)
  if (!uid || !fallback || !sameHref(href, own)) return null
  store.transaction(() => {
    if (store.davObjects(type, op.folder).some((o) => o.href === href)) {
      store.removeObjects(type, [href])
      store.upsertObjects(type, op.folder, [{ href: fallback, etag, uid, data }])
    }
    for (const o of store.pending().filter(isDavOp)) {
      if (o.payload.href === href) store.setPayload(o.id, { ...o.payload, href: fallback })
      if (o.kind === 'dav-put' && o.payload.waitsFor === op.id && sameHref(o.payload.from, href)) {
        store.setPayload(o.id, { ...o.payload, from: fallback })
      }
    }
  })
  return store.pending().find((o) => o.id === op.id)
}

const COPIED_CHANGED = 'It was changed on the server meanwhile. Your edit was saved as a separate copy.'
const COPIED_TAKEN = 'Another item was already on the server under the same name. Yours was saved as a separate copy.'
const COPIED_UNCHECKED = 'The server would not show what it already holds under this name. Your change was saved as a separate copy.'
const UNSAVED = 'The server would not show what it already holds under this name and refused a copy. Your change is kept on this computer until you dismiss this.'
const MAX_CHECKS = 5

async function giveUp(context) {
  const { acct, store, op } = context
  if (waitingFor(store, op.id).some((o) => o.kind === 'dav-put')) throw new Error(MOVE_KEPT)
  if (deletesOf(store, op.payload.href).length) {
    finish(store, op.id)
    return 'done'
  }
  try {
    await putCopy(context)
  } catch (err) {
    if (davErrorResponse(err, acct).code === 'dav_unreachable') throw err
    store.setPayload(op.id, { ...op.payload, unsaved: true })
    store.failOp(op.id, UNSAVED)
    return 'failed'
  }
  keptAsCopy(store, op, COPIED_UNCHECKED)
  return 'failed'
}

async function replayCreated(context) {
  const { acct, store, op } = context
  const { href, data, first } = op.payload
  let server
  try {
    server = await readServer(context, href)
  } catch (err) {
    if (davErrorResponse(err, acct).code === 'dav_unreachable') throw err
    const checks = (op.payload.checks || 0) + 1
    if (checks >= MAX_CHECKS) return giveUp(context)
    store.setPayload(op.id, { ...op.payload, checks })
    store.noteAttempt(op.id, String(err.message))
    return 'held'
  }
  if (sameFacts(server.data, data)) {
    follow(store, href, op.payload.type === 'calendar' ? server.strong : server.etag)
    finish(store, op.id)
    return 'done'
  }
  if (first && sameFacts(server.data, first)) {
    const revision = op.payload.type === 'calendar' ? server.strong : server.etag
    if (revision) return sendPut(context, { 'If-Match': quoted(revision) })
  }
  const sameUid = uidText(uidOf(server.data)) === uidText(uidOf(data))
  const moved = !sameUid && renamed(context)
  if (moved) return replayPut({ ...context, op: moved })
  if (waitingFor(store, op.id).some((o) => o.kind === 'dav-put')) throw new Error(MOVE_KEPT)
  if (deletesOf(store, href).length || (sameUid && !first && !op.payload.from && holdsAll(server.data, data))) {
    finish(store, op.id)
    return 'done'
  }
  await putCopy(context)
  keptAsCopy(store, op, sameUid ? COPIED_CHANGED : COPIED_TAKEN)
  return 'failed'
}

async function replayPut(context) {
  const { store, op } = context
  const { etag, type, verified } = op.payload
  if (type === 'calendar' && etag && (!verified || !validCalendarRevision(etag))) {
    store.setPayload(op.id, { ...op.payload, unsaved: true })
    store.failOp(op.id, 'The calendar revision could not be verified. Your changes remain on this computer.')
    return 'failed'
  }
  try {
    return await sendPut(context, etag ? { 'If-Match': quoted(etag) } : { 'If-None-Match': '*' })
  } catch (err) {
    const moved = refusesName(err, op.payload.href) && renamed(context)
    if (moved) return replayPut({ ...context, op: moved })
    if (err.davStatus === 412 && op.payload.create) return replayCreated(context)
    if (err.davStatus !== 412 && !(err.davStatus === 404 && etag)) throw err
    await putCopy(context)
    keptAsCopy(store, op, err.davStatus === 404
      ? 'It was deleted on the server meanwhile. Your edit was saved as a separate copy.'
      : COPIED_CHANGED)
    return 'failed'
  }
}

const KEPT = 'It was changed on the server meanwhile, so it was not deleted.'

async function replayDelete({ acct, store, dav, op }) {
  const { href, versions } = op.payload
  let { etag } = op.payload
  try {
    const calendar = op.payload.type === 'calendar'
    if (calendar && etag && (!op.payload.verified || !validCalendarRevision(etag))) {
      store.failOp(op.id, 'The calendar version could not be verified, so it was not deleted.')
      return 'failed'
    }
    if (!etag && versions) {
      const server = await readServer({ acct, dav }, href)
      if (!versions.some((v) => sameObject(server.data, v))) {
        store.failOp(op.id, KEPT)
        return 'failed'
      }
      etag = calendar ? server.strong : server.etag
    }
    if (!etag) {
      store.failOp(op.id, 'The server version could not be verified, so it was not deleted.')
      return 'failed'
    }
    await dav.request('DELETE', href, null, null, acct, undefined, { 'If-Match': quoted(etag) })
    store.completeOp(op.id)
    return 'done'
  } catch (err) {
    if (err.davStatus === 404 || err.davStatus === 410) { store.completeOp(op.id); return 'done' }
    if (err.davStatus === 412) {
      store.failOp(op.id, KEPT)
      return 'failed'
    }
    throw err
  }
}

function failDependents(store, id) {
  const dependents = store.pending().filter((op) => op.payload.after === id)
  for (const op of dependents) store.failOp(op.id, 'The task it belongs to was not deleted, so it was kept.')
  return dependents.length
}

export async function flushDavOutbox({ acct, store, dav = realDav, shouldStop = () => false }) {
  const counts = { done: 0, failed: 0 }
  if (isDavLocked(acct)) return counts
  const held = new Set()
  const waits = (op) => held.has(op.payload.href) || store.pending().some((o) => o.id === op.payload.after || o.id === op.payload.waitsFor)
  for (const { id } of store.pending().filter(isDavOp)) {
    if (shouldStop()) break
    const op = store.pending().find((o) => o.id === id)
    if (!op || waits(op)) continue
    if (op.payload.waitsFor) {
      store.transaction(() => {
        if (op.kind === 'dav-put') {
          const previous = store.failedOps().find((put) => put.id === op.payload.waitsFor)
          if (previous?.payload.create && sameHref(previous.payload.href, op.payload.from)) {
            const { type, href, data } = previous.payload
            const draft = store.davObjects(type, previous.folder).find((row) => row.href === href)
            if (draft && !draft.etag && draft.data === data) store.removeObjects(type, [href])
          }
          const bound = waitingFor(store, op.id)
          for (const removal of bound.filter((o) => o.kind === 'dav-delete')) {
            const { object, ...payload } = removal.payload
            store.setPayload(removal.id, payload)
          }
          if (!bound.some((o) => o.kind === 'dav-put')) store.setPayload(op.id, { ...op.payload, unsaved: true })
          store.failOp(op.id, 'The previous move failed. Your latest change is kept on this computer until you dismiss it.')
        } else {
          showSource(store, op)
          store.failOp(op.id, MOVE_KEPT)
        }
      })
      counts.failed += 1 + failDependents(store, op.id)
      continue
    }
    try {
      const outcome = await (op.kind === 'dav-put' ? replayPut : replayDelete)({ acct, store, dav, op })
      if (outcome === 'held') {
        held.add(store.pending().find((o) => o.id === id).payload.href)
        for (const source of waitingFor(store, id)) showSource(store, source)
        continue
      }
      if (outcome === 'done' && op.payload.object) store.removeObjects(op.payload.type, [op.payload.href])
      counts[outcome]++
      if (outcome === 'failed') counts.failed += failDependents(store, op.id)
    } catch (err) {
      if (davErrorResponse(err, acct).code === 'dav_unreachable') {
        store.noteAttempt(op.id, err.message)
        throw err
      }
      if (op.payload.recovery) store.setPayload(op.id, { ...op.payload, unsaved: true })
      store.failOp(op.id, String((err && err.message) || 'The change could not be applied').slice(0, 200))
      counts.failed += 1 + failDependents(store, op.id)
    }
  }
  return counts
}
